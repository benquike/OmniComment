import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import * as Mocha from 'mocha';
import {
  getActiveMarkdownContext,
  getCommentDecoratorForTesting,
  getCommentServiceForTesting,
  getInlineCommentControllerForTesting,
  getCommentBoxConfig,
  saveCommentBoxConfigHandler,
  resolveAnchorSelectionForThread,
  parseAddCommentArgument,
  ensureGlyphMarginForDocument,
  getSelectionCodeLensProviderForTesting
} from '../../extension';
import { CommentCodeActionProvider } from '../../providers/CommentCodeActionProvider';
import {
  OmniCommentDraftReplyItem,
  OmniCommentInlineItem,
  describeReplyTarget
} from '../../providers/InlineCommentController';
import { CommentSidebarProvider } from '../../providers/CommentSidebarProvider';
import {
  syncPdfViewerIntegration,
  syncTomokiPdfIntegration,
  syncVscodePdfIntegration
} from '../../pdf/PdfIntegration';
import { computeFileVersion, openCommentStore } from '../../storage/CommentStore';
import { toCanonicalStoreKey } from '../../services/CommentService';
import {
  registerWorkspaceStorage,
  resolveStorageDirForTarget
} from '../../storage/WorkspaceDbRegistry';
import { runOmniCommentCli } from '../../cli/omnicommentCli';
import { handleMcpJsonRpcRequest } from '../../mcp/omnicommentMcpServer';
import { Comment, FileCommentVersionStatus, Reply, resolveCommentBoxDimensions } from '../../core/types';

const suite = Mocha.suite;
const test = Mocha.test;
const suiteSetup = Mocha.suiteSetup;
const teardown = Mocha.teardown;

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 8000,
  intervalMs = 50
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

suite('Plain Text (.txt) Mode End-to-End Test Suite', () => {
  let tempDir: string;

  suiteSetup(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnicomment-txt-test-'));
    const initDoc = await vscode.workspace.openTextDocument({
      language: 'plaintext',
      content: 'Initializing Plain Text Mode Tests\n'
    });
    await vscode.window.showTextDocument(initDoc);
  });

  teardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  // Topology: .txt file -> openTextDocument -> verify plaintext languageId -> getActiveMarkdownContext
  // Expected: Document opens with languageId 'plaintext' and resolves successfully in getActiveMarkdownContext.
  test('Txt 1: Plain text document resolution and language verification', async () => {
    const filePath = path.join(tempDir, 'project-spec.txt');
    fs.writeFileSync(
      filePath,
      'Project Specification Notes\n\nSection 1: Architecture Overview and System Goals.\n',
      'utf-8'
    );
    const fileUri = vscode.Uri.file(filePath);
    const document = await vscode.workspace.openTextDocument(fileUri);
    const editor = await vscode.window.showTextDocument(document);

    assert.strictEqual(document.languageId, 'plaintext');
    const ctx = await getActiveMarkdownContext(fileUri);
    assert.ok(ctx, 'Plain text (.txt) document must resolve in getActiveMarkdownContext');
    assert.strictEqual(ctx?.document.uri.fsPath, fileUri.fsPath);
    assert.ok(ctx?.editor, 'Standard text editor instance should be attached');
  });

  // Topology: Text selection in .txt editor -> omnicomment.editorCommentAction(addComment) -> verify storage block
  // Expected: Comment persists in comment block appended at the end of the .txt file with valid JSON.
  test('Txt 2: Add comment on selected phrase in .txt document and verify file storage', async () => {
    const filePath = path.join(tempDir, 'requirements.txt');
    fs.writeFileSync(
      filePath,
      'System Requirements\n\nHigh throughput and low latency are critical requirements.\n',
      'utf-8'
    );
    const fileUri = vscode.Uri.file(filePath);
    const document = await vscode.workspace.openTextDocument(fileUri);
    const editor = await vscode.window.showTextDocument(document);

    const targetPhrase = 'critical requirements';
    const lineIndex = 2;
    const startChar = document.lineAt(lineIndex).text.indexOf(targetPhrase);
    assert.ok(startChar !== -1);
    editor.selection = new vscode.Selection(
      new vscode.Position(lineIndex, startChar),
      new vscode.Position(lineIndex, startChar + targetPhrase.length)
    );

    const commentBody = 'Need quantified SLA targets here (p99 latency < 10ms)';
    await vscode.commands.executeCommand('omnicomment.editorCommentAction', {
      type: 'addComment',
      uri: fileUri,
      anchorText: targetPhrase,
      content: commentBody
    });

    const commentService = getCommentServiceForTesting();
    await waitForCondition(() => {
      const comments = commentService.parseComments(document);
      return comments.length === 1;
    });

    const comments = commentService.parseComments(document);
    assert.strictEqual(comments.length, 1);
    assert.strictEqual(comments[0].anchor.text, targetPhrase);
    assert.strictEqual(comments[0].content, commentBody);

    // Database storage (default): the .txt file itself is never modified or dirtied
    const rawFileContent = document.getText();
    assert.ok(!rawFileContent.includes('<!-- omnicomment'), 'Comments must not be written into the .txt file');
    assert.strictEqual(document.isDirty, false, 'Adding a comment must not make the file dirty');
    commentService.clearCache(document);
    assert.strictEqual(
      commentService.getComments(document)[0]?.content,
      commentBody,
      'Comment must persist in the extension store'
    );
  });

  // Topology: Active comment on .txt -> omnicomment.editorCommentAction(reply) -> omnicomment.editorCommentAction(resolve)
  // Expected: Reply appended to comment thread; thread status transitions to resolved.
  test('Txt 3: Reply to comment and resolve thread in .txt document', async () => {
    const filePath = path.join(tempDir, 'action-items.txt');
    fs.writeFileSync(
      filePath,
      'Weekly Action Items\n\nReview pull requests by Friday afternoon.\n',
      'utf-8'
    );
    const fileUri = vscode.Uri.file(filePath);
    const document = await vscode.workspace.openTextDocument(fileUri);
    await vscode.window.showTextDocument(document);

    const anchorPhrase = 'Friday afternoon';
    await vscode.commands.executeCommand('omnicomment.editorCommentAction', {
      type: 'addComment',
      uri: fileUri,
      anchorText: anchorPhrase,
      content: 'Can we move deadline to Thursday noon?'
    });

    const commentService = getCommentServiceForTesting();
    await waitForCondition(() => commentService.parseComments(document).length === 1);
    let comments = commentService.parseComments(document);
    const commentId = comments[0].id;

    // Add reply
    await vscode.commands.executeCommand('omnicomment.editorCommentAction', {
      type: 'addReply',
      uri: fileUri,
      commentId,
      content: 'Agreed, updating team schedule.'
    });

    await waitForCondition(() => {
      const updated = commentService.getComments(document);
      return Boolean(updated[0]?.replies && updated[0].replies.length === 1);
    });

    comments = commentService.getComments(document);
    assert.strictEqual(comments[0].replies?.length, 1);
    assert.strictEqual(comments[0].replies[0].content, 'Agreed, updating team schedule.');

    // Toggle resolve
    await vscode.commands.executeCommand('omnicomment.editorCommentAction', {
      type: 'resolveComment',
      uri: fileUri,
      commentId
    });

    await waitForCondition(() => {
      const resolvedList = commentService.getComments(document);
      return resolvedList[0]?.resolved === true;
    });

    comments = commentService.getComments(document);
    assert.strictEqual(comments[0].resolved, true);
  });

  // Topology: Document selection in .txt editor -> CommentCodeActionProvider.provideCodeActions -> Quick Action
  // Expected: CodeActionProvider produces Refactor action titled '💬 Add OmniComment on "..."'.
  test('Txt 4: Code Action Provider supplies quick fix action on .txt text selection', async () => {
    const filePath = path.join(tempDir, 'plain-notes.txt');
    fs.writeFileSync(filePath, 'Important configuration setting: MAX_RETRIES=5\n', 'utf-8');
    const fileUri = vscode.Uri.file(filePath);
    const document = await vscode.workspace.openTextDocument(fileUri);

    const provider = new CommentCodeActionProvider();
    const selection = new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 31));
    const actions = provider.provideCodeActions(
      document,
      selection,
      { diagnostics: [], triggerKind: vscode.CodeActionTriggerKind.Invoke, only: undefined },
      new vscode.CancellationTokenSource().token
    );

    assert.ok(actions.length > 0, 'Must provide code action on plain text selection');
    const action = actions[0] as vscode.CodeAction;
    assert.ok(action.title.includes('Add OmniComment'), 'Action title must mention OmniComment');
    assert.strictEqual(action.command?.command, 'omnicomment.addComment');
  });

  // Topology: Inline comment controller on .txt -> verify thread count -> delete comment -> verify thread disposed
  // Expected: Inline controller thread is created for .txt document and cleaned up upon deletion.
  test('Txt 5: Inline thread lifecycle and comment deletion in .txt document', async () => {
    const filePath = path.join(tempDir, 'delete-test.txt');
    fs.writeFileSync(filePath, 'Draft document subject to immediate removal.\n', 'utf-8');
    const fileUri = vscode.Uri.file(filePath);
    const document = await vscode.workspace.openTextDocument(fileUri);
    await vscode.window.showTextDocument(document);

    const phrase = 'immediate removal';
    await vscode.commands.executeCommand('omnicomment.editorCommentAction', {
      type: 'addComment',
      uri: fileUri,
      anchorText: phrase,
      content: 'Flagged for deprecation'
    });

    const commentService = getCommentServiceForTesting();
    await waitForCondition(() => commentService.parseComments(document).length === 1);

    const inlineController = getInlineCommentControllerForTesting();
    assert.strictEqual(inlineController.getThreadCount(fileUri), 1);

    const commentId = commentService.parseComments(document)[0].id;
    await vscode.commands.executeCommand('omnicomment.editorCommentAction', {
      type: 'deleteComment',
      uri: fileUri,
      commentId
    });

    await waitForCondition(() => commentService.parseComments(document).length === 0);
    assert.strictEqual(inlineController.getThreadCount(fileUri), 0);
  });

  // Topology: xxx.log file -> openTextDocument -> text selection -> addComment -> reply -> resolve
  // Expected: xxx.log document resolves in getActiveMarkdownContext, comment persists in comment block, inline thread created.
  test('Log 1: Log file (xxx.log) full commenting lifecycle, action provider, and thread verification', async () => {
    const filePath = path.join(tempDir, 'xxx.log');
    fs.writeFileSync(
      filePath,
      '2026-10-29 15:48:00 [INFO] Starting telemetry service on port 9090\n' +
      '2026-10-29 15:48:01 [WARN] Slow database query detected: duration=450ms\n' +
      '2026-10-29 15:48:02 [ERROR] Fatal database connection error: connection pool exhausted\n',
      'utf-8'
    );
    const fileUri = vscode.Uri.file(filePath);
    const document = await vscode.workspace.openTextDocument(fileUri);
    const editor = await vscode.window.showTextDocument(document);

    const ctx = await getActiveMarkdownContext(fileUri);
    assert.ok(ctx, 'Log file (xxx.log) must resolve in getActiveMarkdownContext');
    assert.strictEqual(ctx?.document.uri.fsPath, fileUri.fsPath);

    // CodeAction verification on xxx.log
    const provider = new CommentCodeActionProvider();
    const targetPhrase = 'connection pool exhausted';
    const lineIndex = 2;
    const startChar = document.lineAt(lineIndex).text.indexOf(targetPhrase);
    assert.ok(startChar !== -1);
    const selection = new vscode.Selection(
      new vscode.Position(lineIndex, startChar),
      new vscode.Position(lineIndex, startChar + targetPhrase.length)
    );
    editor.selection = selection;

    const actions = provider.provideCodeActions(
      document,
      selection,
      { diagnostics: [], triggerKind: vscode.CodeActionTriggerKind.Invoke, only: undefined },
      new vscode.CancellationTokenSource().token
    );
    assert.ok(actions.length > 0, 'CodeActionProvider must provide action for xxx.log selection');
    const firstAction = actions[0] as vscode.CodeAction;
    assert.ok(firstAction.title.includes('Add OmniComment'));

    // Submit comment on log line
    const commentBody = 'Root cause: Max connections set too low (size: 10). Increase to 50.';
    await vscode.commands.executeCommand('omnicomment.editorCommentAction', {
      type: 'addComment',
      uri: fileUri,
      anchorText: targetPhrase,
      content: commentBody
    });

    const commentService = getCommentServiceForTesting();
    await waitForCondition(() => commentService.parseComments(document).length === 1);

    const comments = commentService.parseComments(document);
    assert.strictEqual(comments.length, 1);
    assert.strictEqual(comments[0].anchor.text, targetPhrase);
    assert.strictEqual(comments[0].content, commentBody);

    // Verify inline controller thread
    const inlineController = getInlineCommentControllerForTesting();
    assert.strictEqual(inlineController.getThreadCount(fileUri), 1);

    // Reply to log comment
    const commentId = comments[0].id;
    await vscode.commands.executeCommand('omnicomment.editorCommentAction', {
      type: 'addReply',
      uri: fileUri,
      commentId,
      content: 'Config patch applied in staging.'
    });

    await waitForCondition(() => {
      const updated = commentService.getComments(document);
      return Boolean(updated[0]?.replies && updated[0].replies.length === 1);
    });

    // Resolve log comment
    await vscode.commands.executeCommand('omnicomment.editorCommentAction', {
      type: 'resolveComment',
      uri: fileUri,
      commentId
    });

    await waitForCondition(() => {
      const resolvedList = commentService.getComments(document);
      return resolvedList[0]?.resolved === true;
    });

    assert.strictEqual(commentService.getComments(document)[0].resolved, true);

    // Database storage (default): the .log file stays clean while comments persist in the store
    const rawLog = document.getText();
    assert.ok(!rawLog.includes('<!-- omnicomment'), 'Comments must not be written into xxx.log');
    assert.strictEqual(document.isDirty, false, 'Comment actions must not make xxx.log dirty');
    assert.ok(rawLog.includes('connection pool exhausted'), 'Anchor text must still be present');
    commentService.clearCache(document);
    assert.strictEqual(commentService.getComments(document)[0]?.resolved, true, 'Resolved state persisted');
  });

  // Topology: Text selection in .txt editor -> updateSelectionDecoration -> line gutter active
  // Expected: Calling updateSelectionDecoration on .txt editor with active text selection sets gutter decorations properly.
  test('Txt 6: Dynamic selection gutter icon updates on plain text selection', async () => {
    const filePath = path.join(tempDir, 'selection-gutter.txt');
    fs.writeFileSync(
      filePath,
      'Line 1: Header\nLine 2: Highlighted line for gutter bubble test\nLine 3: Footer\n',
      'utf-8'
    );
    const fileUri = vscode.Uri.file(filePath);
    const document = await vscode.workspace.openTextDocument(fileUri);
    const editor = await vscode.window.showTextDocument(document);

    // Initial empty selection -> should clear decorations without error
    editor.selection = new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0));
    const decorator = getCommentDecoratorForTesting();
    decorator.updateSelectionDecoration(editor);

    // Non-empty selection on Line 2
    editor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 15));
    assert.doesNotThrow(() => {
      decorator.updateSelectionDecoration(editor);
    });

    // Invariant: Verify code action provider supplies gutter/margin lightbulb action on selection
    const codeActions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      'vscode.executeCodeActionProvider',
      document.uri,
      editor.selection
    );
    assert.ok(codeActions && codeActions.length >= 1, 'CodeAction must be available on text selection in .txt editor');
    const commentAction = codeActions.find(a => a.title.includes('Add OmniComment'));
    assert.ok(commentAction, 'Must supply Add OmniComment code action on text selection');

    // Invariant: Verify configurationDefaults enable glyph margin for text modes so gutter icons are visible
    const pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', '..', '..', 'package.json'), 'utf-8')
    );
    assert.strictEqual(pkg.contributes.configurationDefaults['[plaintext]']['editor.glyphMargin'], true);
    assert.strictEqual(pkg.contributes.configurationDefaults['[markdown]']['editor.glyphMargin'], true);
    assert.strictEqual(pkg.contributes.configurationDefaults['[txt]']['editor.glyphMargin'], true);
    assert.strictEqual(pkg.contributes.configurationDefaults['[log]']['editor.glyphMargin'], true);
    assert.ok(
      pkg.contributes.menus['editor/lineNumber/context'].some(
        (m: { command: string }) => m.command === 'omnicomment.addComment'
      ),
      'Must contribute editor/lineNumber/context menu for gutter right-click'
    );

    // Clear selection
    editor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 0));
    assert.doesNotThrow(() => {
      decorator.updateSelectionDecoration(editor);
    });
  });

  // Topology: Markdown text -> OmniCommentInlineItem -> verify body is MarkdownString with rich markdown
  // Expected: OmniCommentInlineItem body is an instance of vscode.MarkdownString containing formatted text.
  test('Txt 7: OmniCommentInlineItem formats markdown strings properly for root and reply comments', () => {
    const rootItem = new OmniCommentInlineItem(
      'c-1',
      undefined,
      'Reviewing **critical** section with `test()` code',
      'Alice',
      new Date().toISOString(),
      'anchor phrase',
      'Line 10'
    );
    assert.strictEqual(rootItem.body.isTrusted, true);
    assert.ok(rootItem.body.value.includes('**critical**'));
    assert.ok(rootItem.body.value.includes('`test()`'));
    assert.ok(rootItem.body.value.includes('> **Line 10:** `anchor phrase`'));

    const replyItem = new OmniCommentInlineItem(
      'c-1',
      'r-1',
      'Reply with [documentation link](https://example.com)',
      'Bob',
      new Date().toISOString()
    );
    assert.ok(replyItem.body.value.includes('[documentation link](https://example.com)'));
  });

  // Topology: Read index.css & omniAnnotations.js -> verify redesigned compact sizing and thread connector
  // Expected: Card width is min 300px, max 440px, replies list has border-left indent guide, avatar is styled.
  test('Txt 8: Inline comment card redesign verifies compact dimensions, thread guide, and markdown styling', () => {
    const cssPath = path.join(__dirname, '../../../media/markdown-editor/index.css');
    const cssContent = fs.readFileSync(cssPath, 'utf-8');
    assert.ok(cssContent.includes('300px') && cssContent.includes('min-width'), 'Must enforce compact min-width 300px');
    assert.ok(cssContent.includes('440px') && cssContent.includes('max-width'), 'Must enforce compact max-width 440px');
    assert.ok(cssContent.includes('border-left: 2px solid'), 'Must include thread connector guide');
    assert.ok(cssContent.includes('.omni-inline-avatar'), 'Must include avatar style');
    assert.ok(cssContent.includes('.omni-comment-inline-code'), 'Must include inline code styling');
    assert.ok(cssContent.includes('.omni-comment-code-block'), 'Must include code block styling');
  });

  // Topology: resolveCommentBoxDimensions({ widthMode: ... }) -> verify minWidth, maxWidth, fontSize
  // Expected: Compact = 280-360px/11px, Standard = 320-460px/12px, Wide = 420-640px/13px, Custom = user values.
  test('Txt 9: resolveCommentBoxDimensions correctly calculates bounds across compact, standard, wide, and custom modes', () => {
    const compactDims = resolveCommentBoxDimensions({ widthMode: 'compact' });
    assert.strictEqual(compactDims.minWidth, 280);
    assert.strictEqual(compactDims.maxWidth, 360);
    assert.strictEqual(compactDims.fontSize, 11);

    const standardDims = resolveCommentBoxDimensions({ widthMode: 'standard' });
    assert.strictEqual(standardDims.minWidth, 320);
    assert.strictEqual(standardDims.maxWidth, 460);
    assert.strictEqual(standardDims.fontSize, 12);

    const wideDims = resolveCommentBoxDimensions({ widthMode: 'wide' });
    assert.strictEqual(wideDims.minWidth, 420);
    assert.strictEqual(wideDims.maxWidth, 640);
    assert.strictEqual(wideDims.fontSize, 13);

    const customDims = resolveCommentBoxDimensions({
      widthMode: 'custom',
      minWidth: 500,
      maxWidth: 750,
      fontSize: 15
    });
    assert.strictEqual(customDims.minWidth, 500);
    assert.strictEqual(customDims.maxWidth, 750);
    assert.strictEqual(customDims.fontSize, 15);
  });

  // Topology: omniAnnotations.js & package.json -> verify configuration popover, commands, and settings schema
  // Expected: package.json contributes commentBox configuration; omniAnnotations includes gear button and popover HTML.
  test('Txt 10: Configurable comment box features (settings gear, popover controls, default author fallback, and commands) are present and operational', async () => {
    const pkgPath = path.join(__dirname, '../../../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    const configProps = pkg.contributes.configuration.properties;

    assert.ok(configProps['omnicomment.commentBox.widthMode'], 'Must declare widthMode setting');
    assert.ok(configProps['omnicomment.commentBox.minWidth'], 'Must declare minWidth setting');
    assert.ok(configProps['omnicomment.commentBox.maxWidth'], 'Must declare maxWidth setting');
    assert.ok(configProps['omnicomment.commentBox.fontSize'], 'Must declare fontSize setting');
    assert.ok(configProps['omnicomment.commentBox.enableMarkdown'], 'Must declare enableMarkdown setting');
    assert.ok(configProps['omnicomment.commentBox.showAvatars'], 'Must declare showAvatars setting');
    assert.ok(configProps['omnicomment.commentBox.showThreadGuide'], 'Must declare showThreadGuide setting');
    assert.ok(configProps['omnicomment.commentBox.defaultAuthor'], 'Must declare defaultAuthor setting');

    const jsPath = path.join(__dirname, '../../../media/markdown-editor/omniAnnotations.js');
    const jsContent = fs.readFileSync(jsPath, 'utf-8');
    assert.ok(jsContent.includes('data-action="configure-comment-box"'), 'Must have gear button trigger');
    assert.ok(jsContent.includes('omni-config-popover'), 'Must render configuration popover');
    assert.ok(jsContent.includes('data-config-set="widthMode"'), 'Must allow setting width mode');
    assert.ok(jsContent.includes('data-config-toggle="enableMarkdown"'), 'Must allow toggling markdown');

    // Test getCommentBoxConfig and saveCommentBoxConfigHandler
    const currentConfig = getCommentBoxConfig();
    assert.ok(typeof currentConfig.widthMode === 'string');
    assert.ok(typeof currentConfig.fontSize === 'number');

    await saveCommentBoxConfigHandler({ fontSize: 13 });
    const updated = getCommentBoxConfig();
    assert.strictEqual(updated.fontSize, 13);
  });

  // Topology: Gutter comment (+) click / line-number right-click / hover array -> parseAddCommentArgument -> structured options
  // Expected: Extracts preferredUri, targetRange, content, and selectedText from polymorphic argument payloads.
  test('Txt 11: parseAddCommentArgument parses gutter click, line context, and hover arguments', () => {
    // Case 1: VS Code CommentReply (from gutter + comment range)
    const threadRange = new vscode.Range(2, 0, 2, 10);
    const mockThread = {
      uri: vscode.Uri.file('/tmp/notes.txt'),
      range: threadRange
    };
    const replyArg = {
      thread: mockThread,
      text: 'Gutter comment text'
    };
    const parsedReply = parseAddCommentArgument(replyArg);
    assert.strictEqual(parsedReply.preferredUri?.path, '/tmp/notes.txt');
    assert.strictEqual(parsedReply.targetRange?.start.line, 2);
    assert.strictEqual(parsedReply.content, 'Gutter comment text');

    // Case 2: Line number context (from editor/lineNumber/context)
    const lineArg = {
      lineNumber: 5,
      uri: vscode.Uri.file('/tmp/notes.txt')
    };
    const parsedLine = parseAddCommentArgument(lineArg);
    assert.strictEqual(parsedLine.preferredUri?.path, '/tmp/notes.txt');
    assert.strictEqual(parsedLine.targetRange?.start.line, 4);

    // Case 3: Hover parameter array
    const hoverArg = [
      {
        uri: vscode.Uri.file('/tmp/notes.txt'),
        selectedText: 'Highlighted text'
      }
    ];
    const parsedHover = parseAddCommentArgument(hoverArg);
    assert.strictEqual(parsedHover.preferredUri?.path, '/tmp/notes.txt');
    assert.strictEqual(parsedHover.selectedText, 'Highlighted text');

    // Case 4: Hover command link JSON-encodes the Uri as a string
    const parsedStringUri = parseAddCommentArgument({ uri: 'file:///tmp/notes.txt' });
    assert.strictEqual(parsedStringUri.preferredUri?.path, '/tmp/notes.txt');
  });

  // Topology: select text in .txt -> SelectionCodeLensProvider lens -> click (selection already collapsed) -> addComment
  // Expected: Lens exists on selection line; executing its command anchors the comment to the lens range.
  test('Txt 12: Clickable selection CodeLens adds a comment in .txt mode', async () => {
    const filePath = path.join(tempDir, 'lens-click.txt');
    fs.writeFileSync(filePath, 'Header line\nPlease review this sentence\nFooter\n', 'utf-8');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(new vscode.Position(1, 7), new vscode.Position(1, 13));

    const provider = getSelectionCodeLensProviderForTesting();
    provider.setTargetForTesting(editor);
    const lenses = provider.provideCodeLenses(document);
    assert.strictEqual(lenses.length, 1, 'One clickable lens must appear above the selection');
    assert.strictEqual(lenses[0].range.start.line, 1);
    const lensCommand = lenses[0].command!;
    assert.strictEqual(lensCommand.command, 'omnicomment.addComment');
    assert.ok(lensCommand.title.includes('review'));

    // Simulate the click moving the caret away before the command runs
    editor.selection = new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 0));
    const lensArg = { ...(lensCommand.arguments![0] as object), content: 'Lens click comment' };
    await vscode.commands.executeCommand(lensCommand.command, lensArg);

    const comments = getCommentServiceForTesting().getComments(document);
    const added = comments.find(c => c.content === 'Lens click comment');
    assert.ok(added, 'Clicking the lens must add a comment');
    assert.strictEqual(added!.anchor.text, 'review');

    editor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 0));
    provider.setTargetForTesting(editor);
    assert.strictEqual(provider.provideCodeLenses(document).length, 0, 'Lens must vanish on deselect');
  });

  // Topology: lens/hover built for selection A -> user selects B -> stale command fires -> addComment
  // Expected: Comment anchors to the live selection B, never the stale A; each selection gets its own box.
  test('Txt 13: Different selections produce different comment boxes (no stale anchor reuse)', async () => {
    const filePath = path.join(tempDir, 'stale-selection.txt');
    fs.writeFileSync(filePath, 'alpha first line\nbravo second line\ncharlie third line\n', 'utf-8');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    const editor = await vscode.window.showTextDocument(document);
    const provider = getSelectionCodeLensProviderForTesting();

    // Lens captured while "alpha" was selected
    editor.selection = new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, 5));
    provider.setTargetForTesting(editor);
    const staleArg = provider.provideCodeLenses(document)[0].command!.arguments![0] as object;

    // User now selects "bravo" and clicks the (not yet refreshed) lens
    editor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 5));
    await vscode.commands.executeCommand('omnicomment.addComment', { ...staleArg, content: 'On bravo' });

    // Then selects "charlie" and uses the hover link args (string uri + stale text)
    editor.selection = new vscode.Selection(new vscode.Position(2, 0), new vscode.Position(2, 7));
    await vscode.commands.executeCommand('omnicomment.addComment', {
      uri: document.uri.toString(),
      selectedText: 'alpha',
      content: 'On charlie'
    });

    const comments = getCommentServiceForTesting().getComments(document);
    const onBravo = comments.find(c => c.content === 'On bravo');
    const onCharlie = comments.find(c => c.content === 'On charlie');
    assert.ok(onBravo && onCharlie, 'Both comments must be created');
    assert.strictEqual(onBravo!.anchor.text, 'bravo', 'Must anchor to live selection, not stale lens text');
    assert.strictEqual(onCharlie!.anchor.text, 'charlie', 'Must anchor to live selection, not stale hover text');

    // Each comment must own a distinct inline thread at its own line
    const inline = getInlineCommentControllerForTesting();
    assert.strictEqual(inline.getThreadCount(document.uri), 2, 'Two separate comment boxes expected');
  });

  // Topology: select text in .txt -> selection decoration -> gutter icon only (no inline badge)
  // Expected: Selection decoration has no `after` text badge; gutter decoration is still applied.
  test('Txt 14: Selection shows no inline yellow "💬 Add Comment" badge, gutter icon remains', async () => {
    const compiled = fs.readFileSync(
      path.join(__dirname, '../../decorators/CommentDecorator.js'),
      'utf-8'
    );
    assert.ok(!/contentText:\s*['"`][^'"`]*💬/.test(compiled), 'No inline 💬 badge text may be rendered');
    assert.ok(!compiled.includes('Add Comment (Ctrl+Shift+M)'), 'Old yellow badge text must be gone');

    const filePath = path.join(tempDir, 'no-badge.txt');
    fs.writeFileSync(filePath, 'alpha line\nbravo line\n', 'utf-8');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 5));
    const applied: vscode.DecorationOptions[][] = [];
    const spyEditor = {
      document,
      selection: editor.selection,
      setDecorations: (_t: unknown, opts: vscode.DecorationOptions[]) => applied.push(opts)
    } as unknown as vscode.TextEditor;
    getCommentDecoratorForTesting().updateSelectionDecoration(spyEditor);
    assert.strictEqual(applied.length, 1);
    assert.strictEqual(applied[0].length, 1, 'Gutter selection decoration must still be applied');
    assert.strictEqual(applied[0][0].range.start.line, 1);
  });

  // Topology: comment c -> reply r1 (thread) -> reply r2 inReplyTo r1 -> native ↩ on root -> r3 inReplyTo c
  // Expected: inReplyTo stored only for same-thread targets; quotes render; all three UIs wired.
  test('Txt 15: Reply to a specific comment in the middle of a thread', async () => {
    const filePath = path.join(tempDir, 'reply-to.txt');
    fs.writeFileSync(filePath, 'header\nthe cache layer needs a lock\nfooter\n', 'utf-8');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(new vscode.Position(1, 4), new vscode.Position(1, 15));
    await vscode.commands.executeCommand('omnicomment.addComment', { content: 'Root question' });

    const service = getCommentServiceForTesting();
    const root = service.getComments(document).find(c => c.content === 'Root question')!;
    assert.ok(root, 'root comment created');
    const r1 = await service.addReply(document, root.id, 'First answer');
    const r2 = await service.addReply(document, root.id, 'Answering the first answer', r1!.id);
    const bogus = await service.addReply(document, root.id, 'Dangling target', 'not-in-thread');
    assert.strictEqual(r1!.inReplyTo, undefined, 'plain thread reply has no target');
    assert.strictEqual(r2!.inReplyTo, r1!.id, 'reply to a middle item records its target');
    assert.strictEqual(bogus!.inReplyTo, undefined, 'targets outside the thread are dropped');

    // Persisted to the file and reloaded
    service.clearCache(document);
    const reloaded = service.getComments(document).find(c => c.id === root.id)!;
    assert.strictEqual(reloaded.replies!.find(r => r.id === r2!.id)!.inReplyTo, r1!.id);

    // Native thread: quote label + per-comment ↩ command
    const label = describeReplyTarget(reloaded, reloaded.replies!.find(r => r.id === r2!.id)!);
    assert.ok(label && label.includes('First answer'), `quote names the target, got ${label}`);
    const item = new OmniCommentInlineItem(root.id, r2!.id, 'x', 'me', new Date().toISOString(),
      undefined, undefined, undefined, label);
    assert.ok(item.body.value.includes('Replying to'), 'reply body starts with the quote');

    const rootItem = new OmniCommentInlineItem(root.id, undefined, root.content, root.author, root.createdAt);
    const r3 = await vscode.commands.executeCommand<any>('omnicomment.inlineReplyToComment', rootItem, 'Back to the root');
    assert.ok(r3, 'native ↩ command adds a reply');
    assert.strictEqual(r3.inReplyTo, root.id, 'replying to the root records the root id');

    // VS Code calls comment title actions as (comment, thread); a non-string 2nd arg must not throw
    // (found with real clicks: `.trim()` on the thread object silently aborted the command).
    const viaMenu = await vscode.commands.executeCommand('omnicomment.inlineReplyToComment', rootItem, {
      uri: document.uri,
      comments: []
    });
    assert.strictEqual(viaMenu, undefined, 'menu-style call opens the prompt (no preset text) instead of throwing');

    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../package.json'), 'utf-8'));
    assert.ok(
      pkg.contributes.menus['comments/comment/title'].some(
        (m: { command: string }) => m.command === 'omnicomment.inlineReplyToComment'
      ),
      '↩ button contributed on every native comment'
    );

    // Sidebar webview: generated script parses and has the per-reply reply button
    const sidebarHtml: string = (new CommentSidebarProvider(vscode.Uri.file(path.join(__dirname, '../../..')), () => {}, () => {}, () => {}) as any)
      ._getHtmlContent({ asWebviewUri: (u: vscode.Uri) => u, cspSource: '' });
    const scripts = Array.from(sidebarHtml.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)).map(m => m[1]);
    assert.ok(scripts.length > 0, 'sidebar has an inline script');
    scripts.forEach(code => assert.doesNotThrow(() => new Function(code), 'sidebar script must parse'));
    assert.ok(sidebarHtml.includes('btn-reply-to') && sidebarHtml.includes('inReplyTo: replyTargetId'));

    // Markdown Editor webview: per-reply ↩, target chip, quote, and inReplyTo in the addReply action
    const annotations = fs.readFileSync(path.join(__dirname, '../../../media/markdown-editor/omniAnnotations.js'), 'utf-8');
    assert.doesNotThrow(() => new Function(annotations.replace(/^export\s+/gm, '')), 'omniAnnotations.js must parse');
    for (const marker of ['data-reply-to=', 'clear-reply-target', 'omni-inline-reply-quote', 'inReplyTo']) {
      assert.ok(annotations.includes(marker), `omniAnnotations.js must contain ${marker}`);
    }
  });

  // Topology: storage=database -> comment on file with unsaved edits -> rename -> export -> storage=inFile
  // Expected: file never edited/saved by comment actions; rows follow renames; export/inFile still work.
  test('Txt 16: Database storage keeps files clean, follows renames, and supports export / inFile', async () => {
    const service = getCommentServiceForTesting();
    assert.ok(service.isDatabaseMode(), 'database storage is the default');
    assert.ok(/^sqlite: .*omnicomment\.db$/.test(service.getStoreDescription()), service.getStoreDescription());

    const filePath = path.join(tempDir, 'db-mode.txt');
    fs.writeFileSync(filePath, 'alpha\nkeep this file clean\nomega\n', 'utf-8');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    const editor = await vscode.window.showTextDocument(document);

    // User has unsaved edits; comment actions must neither modify nor save the file
    await editor.edit(b => b.insert(new vscode.Position(0, 0), 'UNSAVED '));
    assert.ok(document.isDirty);
    editor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 4));
    await vscode.commands.executeCommand('omnicomment.addComment', { content: 'DB comment' });
    const added = service.getComments(document).find(c => c.content === 'DB comment')!;
    assert.ok(added, 'comment added');
    await service.addReply(document, added.id, 'DB reply');
    assert.ok(document.isDirty, 'unsaved user edits stay unsaved');
    assert.ok(!fs.readFileSync(filePath, 'utf-8').includes('UNSAVED'), 'file on disk was not saved behind the user');
    assert.ok(!document.getText().includes('<!-- omnicomment'), 'no comment block in the document');
    await vscode.commands.executeCommand('workbench.action.files.revert');

    // Rename inside VS Code moves the stored comments
    const renamedUri = vscode.Uri.file(path.join(tempDir, 'db-mode-renamed.txt'));
    const rename = new vscode.WorkspaceEdit();
    rename.renameFile(document.uri, renamedUri);
    assert.ok(await vscode.workspace.applyEdit(rename));
    const renamedDoc = await vscode.workspace.openTextDocument(renamedUri);
    const moved = service.getComments(renamedDoc).find(c => c.id === added.id);
    assert.ok(moved, 'comments follow the renamed file');
    assert.strictEqual(moved!.replies?.[0]?.content, 'DB reply');

    // Export writes a shareable block into the file (explicit user action)
    await vscode.window.showTextDocument(renamedDoc);
    await vscode.commands.executeCommand('omnicomment.exportCommentsToFile');
    assert.ok(renamedDoc.getText().includes('<!-- omnicomment'), 'export writes the block into the file');
    assert.ok(renamedDoc.getText().includes('DB comment'));
    await vscode.commands.executeCommand('workbench.action.files.revert');

    // inFile mode still works and reads from the document
    const cfg = vscode.workspace.getConfiguration('omnicomment');
    await cfg.update('storage', 'inFile', vscode.ConfigurationTarget.Global);
    try {
      assert.ok(!service.isDatabaseMode());
      service.clearAllCaches();
      assert.strictEqual(service.getComments(renamedDoc).length, 0, 'inFile mode reads the (clean) file');
    } finally {
      await cfg.update('storage', undefined, vscode.ConfigurationTarget.Global);
    }
    service.clearAllCaches();
    assert.ok(service.getComments(renamedDoc).some(c => c.id === added.id), 'back in database mode');
  });

  // Topology: fake vscode-office dir -> syncPdfViewerIntegration x2 -> pdfSaveComments -> store -> adapter
  // Expected: injection is idempotent; PDF comments live in the store in any mode; sidebar context resolves.
  test('Txt 17: PDF viewer integration patches vscode-office and stores PDF comments', async () => {
    const office = path.join(tempDir, 'fake-office');
    fs.mkdirSync(path.join(office, 'resource', 'pdf'), { recursive: true });
    fs.mkdirSync(path.join(office, 'out'), { recursive: true });
    fs.writeFileSync(path.join(office, 'resource', 'pdf', 'viewer.html'), '<html><head><script src="main.js"></script></head><body></body></html>');
    fs.writeFileSync(
      path.join(office, 'out', 'extension.js'),
      'function zS(t,e){}var xP={};function ade(t,e,r){t.on("init",()=>{})}xP.commands.registerCommand("office.markdown.updateOmniCommentConfig",t=>{zS("updateOmniCommentConfig",t||{})});'
    );
    const extRoot = path.join(__dirname, '../../..');
    syncPdfViewerIntegration(extRoot, office);
    syncPdfViewerIntegration(extRoot, office); // idempotent
    const html = fs.readFileSync(path.join(office, 'resource', 'pdf', 'viewer.html'), 'utf-8');
    const host = fs.readFileSync(path.join(office, 'out', 'extension.js'), 'utf-8');
    assert.strictEqual(html.split('omniPdfAnnotations.js').length - 1, 1, 'script injected exactly once');
    assert.strictEqual(html.split('omniPdfAnnotations.css').length - 1, 1, 'styles injected exactly once');
    assert.ok(fs.existsSync(path.join(office, 'resource', 'pdf', 'omniPdfAnnotations.js')), 'asset copied');
    assert.strictEqual(host.split('t.on("omniCommand"').length - 1, 1, 'handler registration injected once');
    assert.strictEqual(host.split('office.pdf.omniEmit').length - 1, 1, 'relay command injected once');
    assert.doesNotThrow(() => new Function(host), 'patched host bundle still parses');
    const viewerJs = fs.readFileSync(path.join(extRoot, 'media', 'pdf-viewer', 'omniPdfAnnotations.js'), 'utf-8');
    assert.doesNotThrow(() => new Function(viewerJs), 'PDF viewer script parses');

    // Also patch mathematic.vscode-pdf (pdf.view) idempotently and verify its bundle still parses
    const vscodePdf = path.join(tempDir, 'fake-vscode-pdf');
    fs.mkdirSync(path.join(vscodePdf, 'assets'), { recursive: true });
    fs.mkdirSync(path.join(vscodePdf, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(vscodePdf, 'dist', 'extension.js'),
      'var g=class{_webviews=new Set;add(t,a){let i={resource:t.toString(),webviewPanel:a};this._webviews.add(i),a.onDidDispose(()=>{this._webviews.delete(i)})}};' +
        'var m=class{resolveCustomEditor(t,a){a.webview.onDidReceiveMessage(async s=>{})}getHtmlForWebview(t,a,i){let s=x=>x,f={url:`${a.asWebviewUri(t.uri)}`};return `<link rel="stylesheet" href="${s("main.css")}"><script src="${s("main.mjs")}" type="module"></script>`}};' +
        'function U(e){e.subscriptions.push(m.register(e))}'
    );
    syncVscodePdfIntegration(extRoot, vscodePdf);
    syncVscodePdfIntegration(extRoot, vscodePdf); // idempotent
    const vpdfHost = fs.readFileSync(path.join(vscodePdf, 'dist', 'extension.js'), 'utf-8');
    assert.ok(fs.existsSync(path.join(vscodePdf, 'assets', 'omniPdfAnnotations.js')), 'vscode-pdf asset copied');
    assert.strictEqual(vpdfHost.split('globalThis.__omniVscodePdfPanels.delete').length - 1, 1, 'panel set hook injected once');
    assert.strictEqual(vpdfHost.split('omniCommand').length - 1, 1, 'message relay injected once');
    assert.strictEqual(vpdfHost.split('documentUri:').length - 1, 1, 'documentUri config injected once');
    assert.strictEqual(vpdfHost.split('omniPdfAnnotations.js').length - 1, 1, 'script tag injected once');
    assert.strictEqual(vpdfHost.split('vscodePdf.omniEmit').length - 1, 1, 'emit command injected once');
    assert.doesNotThrow(() => new Function(vpdfHost), 'patched vscode-pdf host bundle still parses');

    // Also patch tomoki1207.pdf ("Pdf Preview" / pdf.preview) idempotently and verify its files parse
    const tomokiPdf = path.join(tempDir, 'fake-tomoki-pdf');
    fs.mkdirSync(path.join(tomokiPdf, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(tomokiPdf, 'out', 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tomokiPdf, 'out', 'src', 'pdfPreview.js'),
      '"use strict"; class PdfPreview { constructor(extensionRoot, resource, webviewEditor) { ' +
        'this._register(webviewEditor.webview.onDidReceiveMessage((message) => {})); ' +
        'const resolveAsUri = (...p) => p.join("/"); ' +
        'const settings = {\n            cMapUrl: "cmaps"\n        }; ' +
        'const head = `<link rel="stylesheet" href="${resolveAsUri(\'lib\', \'pdf.css\')}">\\n<script src="${resolveAsUri(\'lib\', \'main.js\')}"></script>`; ' +
        '} }'
    );
    fs.writeFileSync(
      path.join(tomokiPdf, 'out', 'src', 'extension.js'),
      '"use strict"; function activate(context) { context.subscriptions.push(vscode.window.registerCustomEditorProvider("pdf.preview", {})); }'
    );
    fs.writeFileSync(
      path.join(tomokiPdf, 'lib', 'main.js'),
      '"use strict"; (function(){ window.addEventListener(\'message\', async function () { const x = 1; }); })();'
    );
    fs.writeFileSync(
      path.join(tomokiPdf, 'package.json'),
      JSON.stringify({
        name: 'pdf',
        publisher: 'tomoki1207',
        activationEvents: ['onCustomEditor:pdf.preview'],
        extensionKind: ['ui']
      })
    );
    syncTomokiPdfIntegration(extRoot, tomokiPdf);
    syncTomokiPdfIntegration(extRoot, tomokiPdf); // idempotent
    const tomokiPreview = fs.readFileSync(path.join(tomokiPdf, 'out', 'src', 'pdfPreview.js'), 'utf-8');
    const tomokiExt = fs.readFileSync(path.join(tomokiPdf, 'out', 'src', 'extension.js'), 'utf-8');
    const tomokiMain = fs.readFileSync(path.join(tomokiPdf, 'lib', 'main.js'), 'utf-8');
    const tomokiPkg = JSON.parse(fs.readFileSync(path.join(tomokiPdf, 'package.json'), 'utf-8'));
    assert.ok(fs.existsSync(path.join(tomokiPdf, 'lib', 'omniPdfAnnotations.js')), 'tomoki-pdf asset copied');
    assert.strictEqual(tomokiPreview.split('__omniSet.delete(webviewEditor)').length - 1, 1, 'tomoki panel set hook injected once');
    assert.strictEqual(tomokiPreview.split('omniCommand').length - 1, 1, 'tomoki message relay injected once');
    assert.strictEqual(tomokiPreview.split('documentUri:').length - 1, 1, 'tomoki documentUri config injected once');
    assert.strictEqual(tomokiPreview.split('omniPdfAnnotations.js').length - 1, 1, 'tomoki script tag injected once');
    assert.strictEqual(tomokiExt.split('tomokiPdf.omniEmit').length - 1, 1, 'tomoki emit command injected once');
    assert.strictEqual(tomokiMain.split('omniSetComments').length - 1, 1, 'tomoki main.js message guard injected once');
    assert.deepStrictEqual(
      tomokiPkg.extensionKind,
      ['workspace', 'ui'],
      'tomoki-pdf extensionKind updated from ["ui"] to ["workspace", "ui"] so it runs on Remote-SSH'
    );
    assert.ok(
      tomokiPkg.activationEvents.includes('onStartupFinished'),
      'tomoki-pdf activationEvents gains onStartupFinished'
    );
    assert.doesNotThrow(() => new Function(tomokiPreview), 'patched tomoki pdfPreview.js still parses');
    assert.doesNotThrow(() => new Function(tomokiExt), 'patched tomoki extension.js still parses');
    assert.doesNotThrow(() => new Function(tomokiMain), 'patched tomoki main.js still parses');

    // PDF comments go to the store regardless of omnicomment.storage
    const pdfUri = vscode.Uri.file(path.join(tempDir, 'paper.pdf'));
    const service = getCommentServiceForTesting();
    const pdfComment = {
      id: 'pdf-c1',
      anchor: { text: 'cache layer', startLine: 0, startChar: 0, endLine: 0, endChar: 0,
        pdf: { page: 1, kind: 'text', rects: [{ x: 0.1, y: 0.2, w: 0.2, h: 0.03 }] } },
      content: 'Which lock?',
      author: 'tester',
      createdAt: new Date().toISOString()
    };
    const cfg = vscode.workspace.getConfiguration('omnicomment');
    await cfg.update('storage', 'inFile', vscode.ConfigurationTarget.Global);
    try {
      assert.ok(await vscode.commands.executeCommand('omnicomment.pdfSaveComments', { uri: pdfUri.toString(), comments: [pdfComment] }));
      service.clearAllCaches();
      assert.strictEqual(service.getCommentsForUri(pdfUri)[0]?.content, 'Which lock?', 'stored even in inFile mode');
    } finally {
      await cfg.update('storage', undefined, vscode.ConfigurationTarget.Global);
    }
    await vscode.commands.executeCommand('omnicomment.pdfHello', { webviewId: 'w1', uri: pdfUri.toString() });

    // Sidebar context: a PDF resolves to a store-backed adapter, and thread ops work on it
    const ctx = await getActiveMarkdownContext(pdfUri);
    assert.ok(ctx && ctx.editor === undefined && ctx.document.uri.toString() === pdfUri.toString());
    const reply = await service.addReply(ctx!.document, 'pdf-c1', 'A mutex is enough');
    assert.ok(reply, 'reply via adapter');
    await service.resolveComment(ctx!.document, 'pdf-c1');
    service.clearAllCaches();
    const stored = service.getCommentsForUri(pdfUri)[0];
    assert.strictEqual(stored.replies?.[0]?.content, 'A mutex is enough');
    assert.strictEqual(stored.resolved, true);
    assert.strictEqual((stored.anchor as any).pdf.page, 1, 'PDF anchor preserved');
  });

  // Topology: v1 SQLite DB -> openCommentStore (migrates to v2) -> save v1 comment -> edit file to v2 -> getFileVersion
  // Expected: SQLite stores file_hash/size/mtime/git_blob; drift detected; comments re-anchor by text and keep createdFileHash.
  test('Txt 18: File version fingerprint is saved in SQLite, migrated from v1, and carried forward across file edits', async () => {
    // 1. Verify v1 -> v2 schema migration preserves existing rows and adds version columns
    const migDir = path.join(tempDir, 'mig-store');
    fs.mkdirSync(migDir, { recursive: true });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { DatabaseSync } = require('node:sqlite');
    const v1DbPath = path.join(migDir, 'omnicomment.db');
    const rawV1 = new DatabaseSync(v1DbPath);
    rawV1.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta (key, value) VALUES ('schema_version', '1');
      CREATE TABLE file_comments (
        file_key   TEXT PRIMARY KEY,
        comments   TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    rawV1
      .prepare('INSERT INTO file_comments (file_key, comments, updated_at) VALUES (?, ?, ?)')
      .run(
        'file:///legacy/doc.txt',
        JSON.stringify([
          {
            id: 'legacy-1',
            anchor: { text: 'hello', startLine: 0, startChar: 0, endLine: 0, endChar: 5 },
            content: 'Legacy comment',
            author: 'alice',
            createdAt: '2026-01-01T00:00:00.000Z'
          }
        ]),
        '2026-01-01T00:00:00.000Z'
      );
    rawV1.close();

    const migratedStore = openCommentStore(migDir);
    assert.strictEqual(migratedStore.load('file:///legacy/doc.txt')[0]?.id, 'legacy-1');
    const targetFile = path.join(tempDir, 'versioned-notes.txt');
    const v1Text = 'line one\ncritical section to review\nline three\n';
    fs.writeFileSync(targetFile, v1Text, 'utf-8');
    const targetUri = vscode.Uri.file(targetFile);
    const v1Info = computeFileVersion(targetUri.toString());
    assert.ok(v1Info && v1Info.fileHash.length === 64, 'SHA-256 fileHash computed');
    assert.strictEqual(v1Info!.fileSize, Buffer.byteLength(v1Text));
    assert.ok(v1Info!.fileMtime, 'fileMtime recorded');
    assert.ok(v1Info!.gitBlob && v1Info!.gitBlob.length === 40, 'gitBlob SHA-1 computed');

    migratedStore.save(targetUri.toString(), [
      {
        id: 'ver-c1',
        anchor: { text: 'critical section', startLine: 1, startChar: 0, endLine: 1, endChar: 16 },
        content: 'Created on v1',
        author: 'bob',
        createdAt: new Date().toISOString()
      }
    ]);
    const rec = migratedStore.loadRecord(targetUri.toString());
    assert.strictEqual(rec?.fileVersion?.fileHash, v1Info!.fileHash, 'SQLite row stores file_hash');
    assert.strictEqual(rec?.fileVersion?.fileSize, v1Info!.fileSize, 'SQLite row stores file_size');
    assert.strictEqual(rec?.comments[0]?.createdFileHash, v1Info!.fileHash, 'Comment stamped with createdFileHash');
    migratedStore.close();

    // 2. End-to-end via CommentService + Agent API: comment on v1, externally edit file to v2, verify drift & re-anchoring
    const service = getCommentServiceForTesting();
    const doc = await vscode.workspace.openTextDocument(targetUri);
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 16));
    await vscode.commands.executeCommand('omnicomment.addComment', { content: 'Tracked v1 comment' });

    const statusV1 = await vscode.commands.executeCommand<FileCommentVersionStatus>(
      'omnicomment.agent.getFileVersion',
      { uri: targetUri.toString() }
    );
    assert.ok(statusV1, 'getFileVersion returns status');
    assert.strictEqual(statusV1!.isFileModifiedSinceLastSave, false, 'File matches stored version initially');
    assert.strictEqual(statusV1!.storedVersion?.fileHash, v1Info!.fileHash);
    assert.strictEqual(statusV1!.comments[0]?.createdFileHash, v1Info!.fileHash);

    // Prepend 2 new lines in the editor (simulating file evolving to v2) without saving comments yet
    await editor.edit(b => b.insert(new vscode.Position(0, 0), 'prepended A\nprepended B\n'));
    const v2Info = computeFileVersion(targetUri.toString(), doc.getText())!;
    assert.notStrictEqual(v2Info.fileHash, v1Info!.fileHash);

    const statusDrifted = await vscode.commands.executeCommand<FileCommentVersionStatus>(
      'omnicomment.agent.getComments',
      { uri: targetUri.toString(), includeVersion: true }
    );
    assert.strictEqual(statusDrifted!.isFileModifiedSinceLastSave, true, 'Detects file drift since last comment save');
    assert.strictEqual(statusDrifted!.storedVersion?.fileHash, v1Info!.fileHash);
    assert.strictEqual(statusDrifted!.currentVersion?.fileHash, v2Info.fileHash);

    // Clear cache and re-parse: comment carries forward to shifted line (line 3) while keeping original createdFileHash
    service.clearCache(doc);
    const carried = service.parseComments(doc).find(c => c.content === 'Tracked v1 comment')!;
    assert.ok(carried, 'Comment carried forward across file edit');
    assert.strictEqual(carried.anchor.startLine, 3, 'Comment re-anchored by text to shifted line');
    assert.strictEqual(carried.createdFileHash, v1Info!.fileHash, 'Original createdFileHash preserved');

    // Adding a second comment on v2 stamps the new comment with v2's hash while preserving v1's createdFileHash on the first
    const second = await service.addCommentByAnchorText(doc, 'line three', 'Added on v2');
    assert.ok(second);
    const statusAfterSave = service.getFileVersionStatus(doc);
    assert.strictEqual(statusAfterSave.isFileModifiedSinceLastSave, false);
    assert.strictEqual(statusAfterSave.storedVersion?.fileHash, v2Info.fileHash);
    const c1After = statusAfterSave.comments.find(c => c.content === 'Tracked v1 comment')!;
    const c2After = statusAfterSave.comments.find(c => c.content === 'Added on v2')!;
    assert.strictEqual(c1After.createdFileHash, v1Info!.fileHash, 'First comment retains v1 createdFileHash');
    assert.strictEqual(c2After.createdFileHash, v2Info.fileHash, 'Second comment gets v2 createdFileHash');
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });

  // Topology: workspace registry -> CLI (post/get/reply/resolve/delete) -> MCP tools/call -> VS Code PDF agent CRUD
  // Expected: External CLI and MCP server auto-discover the workspace DB and perform full CRUD across .txt and .pdf.
  test('Txt 21: External Agent CLI, MCP Server, Registry Discovery, and PDF Agent CRUD', async () => {
    const agentWorkspace = path.join(tempDir, 'agent-ws');
    const agentStoreDir = path.join(tempDir, 'agent-store');
    const registryFile = path.join(tempDir, 'workspaces.json');
    fs.mkdirSync(agentWorkspace, { recursive: true });
    registerWorkspaceStorage([agentWorkspace], agentStoreDir, undefined, registryFile);

    const txtFile = path.join(agentWorkspace, 'review.txt');
    const pdfFile = path.join(agentWorkspace, 'paper.pdf');
    fs.writeFileSync(txtFile, 'alpha line\nbeta target phrase\ngamma line\n', 'utf-8');
    fs.writeFileSync(pdfFile, '%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n', 'utf-8');

    const resolvedDir = resolveStorageDirForTarget(txtFile, { registryPath: registryFile });
    assert.strictEqual(resolvedDir, agentStoreDir, 'Registry resolves workspace storageDir for nested file');

    const runCli = (args: string[]): { code: number; out: string; err: string } => {
      let out = '';
      let err = '';
      const code = runOmniCommentCli([...args, '--db', agentStoreDir], {
        stdout: s => {
          out += s;
        },
        stderr: s => {
          err += s;
        }
      });
      return { code, out, err };
    };

    // 1. CLI post, reply (with --in-reply-to), resolve, get (--format llm), list, and delete on text file
    const postRes = runCli([
      'post',
      txtFile,
      '--anchor',
      'beta target phrase',
      '--content',
      'CLI review comment',
      '--author',
      'cli-bot'
    ]);
    assert.strictEqual(postRes.code, 0, `CLI post failed: ${postRes.err}`);
    const posted = JSON.parse(postRes.out) as Comment;
    assert.strictEqual(posted.anchor.text, 'beta target phrase');
    assert.strictEqual(posted.author, 'cli-bot');

    const reply1Res = runCli([
      'reply',
      txtFile,
      '--id',
      posted.id,
      '--content',
      'First reply',
      '--author',
      'dev'
    ]);
    assert.strictEqual(reply1Res.code, 0);
    const reply1 = JSON.parse(reply1Res.out) as Reply;

    const reply2Res = runCli([
      'reply',
      txtFile,
      '--id',
      posted.id,
      '--in-reply-to',
      reply1.id,
      '--content',
      'Mid-thread reply',
      '--author',
      'cli-bot'
    ]);
    assert.strictEqual(reply2Res.code, 0);
    const reply2 = JSON.parse(reply2Res.out) as Reply;
    assert.strictEqual(reply2.inReplyTo, reply1.id);

    const llmRes = runCli(['get', txtFile, '--format', 'llm']);
    assert.strictEqual(llmRes.code, 0);
    assert.ok(llmRes.out.includes('CLI review comment'));
    assert.ok(llmRes.out.includes(`[replying to ${reply1.id}]`));

    const resolveRes = runCli(['resolve', txtFile, '--id', posted.id]);
    assert.strictEqual(resolveRes.code, 0);
    assert.strictEqual((JSON.parse(resolveRes.out) as Comment).resolved, true);

    const delReplyRes = runCli(['delete', txtFile, '--id', posted.id, '--reply-id', reply1.id]);
    assert.strictEqual(delReplyRes.code, 0);
    assert.strictEqual(JSON.parse(delReplyRes.out).deletedType, 'reply');

    // 2. MCP Server tools/list and tools/call (post on PDF, get version, list files, delete thread)
    const listToolsResp = handleMcpJsonRpcRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list'
    });
    const tools = (listToolsResp?.result as { tools: Array<{ name: string }> }).tools;
    assert.ok(tools.some(t => t.name === 'omnicomment_post_comment'));
    assert.ok(tools.some(t => t.name === 'omnicomment_delete_comment'));

    const mcpPostPdf = handleMcpJsonRpcRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'omnicomment_post_comment',
        arguments: {
          file: pdfFile,
          page: 2,
          anchorText: 'Figure 2',
          content: 'MCP PDF annotation',
          author: 'mcp-agent',
          dbPath: agentStoreDir
        }
      }
    });
    const mcpPdfComment = JSON.parse(
      (mcpPostPdf?.result as { content: Array<{ text: string }> }).content[0].text
    ) as Comment;
    assert.strictEqual(mcpPdfComment.anchor.pdf?.page, 2);
    assert.strictEqual(mcpPdfComment.content, 'MCP PDF annotation');

    const mcpList = handleMcpJsonRpcRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'omnicomment_list_files',
        arguments: { dbPath: agentStoreDir }
      }
    });
    const listedFiles = JSON.parse(
      (mcpList?.result as { content: Array<{ text: string }> }).content[0].text
    ) as Array<{ fsPath: string }>;
    assert.strictEqual(listedFiles.length, 2, 'Both text and PDF files listed in SQLite store');

    const mcpDelete = handleMcpJsonRpcRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'omnicomment_delete_comment',
        arguments: { file: pdfFile, commentId: mcpPdfComment.id, dbPath: agentStoreDir }
      }
    });
    const delPayload = JSON.parse(
      (mcpDelete?.result as { content: Array<{ text: string }> }).content[0].text
    ) as { success: boolean; deletedType: string };
    assert.strictEqual(delPayload.success, true);
    assert.strictEqual(delPayload.deletedType, 'thread');

    // 3. In-process VS Code omnicomment.agent.* commands on PDF files (post, reply, resolve, delete)
    const vsPdfComment = await vscode.commands.executeCommand<Comment>(
      'omnicomment.agent.postComment',
      {
        uri: pdfFile,
        page: 1,
        anchorText: 'Abstract',
        content: 'VS Code agent PDF comment',
        author: 'vscode-agent'
      }
    );
    assert.ok(vsPdfComment, 'omnicomment.agent.postComment supports PDF files');
    assert.strictEqual(vsPdfComment!.anchor.pdf?.page, 1);

    const vsPdfDel = await vscode.commands.executeCommand<{ success: boolean }>(
      'omnicomment.agent.deleteComment',
      { uri: pdfFile, commentId: vsPdfComment!.id }
    );
    assert.strictEqual(vsPdfDel?.success, true);
  });

  // Topology: .py / .ts / .json files in TextEditor -> CodeLens + addComment + inline threads + git diff URI mapping
  // Expected: Any file type (.py, .ts, .json) supports selection CodeLens, inline threads, and clean SQLite storage.
  test('Txt 22: Universal commenting across source code (.py, .ts, .json) and Git diff URIs', async () => {
    const pyPath = path.join(tempDir, 'service.py');
    fs.writeFileSync(
      pyPath,
      'def compute_latency(samples):\n    return sum(samples) / len(samples)\n',
      'utf-8'
    );
    const pyUri = vscode.Uri.file(pyPath);
    const pyDoc = await vscode.workspace.openTextDocument(pyUri);
    const pyEditor = await vscode.window.showTextDocument(pyDoc);

    // Selection CodeLens must appear on Python code
    pyEditor.selection = new vscode.Selection(new vscode.Position(1, 11), new vscode.Position(1, 38));
    const lensProvider = getSelectionCodeLensProviderForTesting();
    lensProvider.setTargetForTesting(pyEditor);
    const lenses = lensProvider.provideCodeLenses(pyDoc);
    assert.strictEqual(lenses.length, 1, 'Selection CodeLens works on .py files');

    // Add comment on Python code -> persists in SQLite without dirtying service.py
    await vscode.commands.executeCommand('omnicomment.addComment', {
      uri: pyUri,
      content: 'Guard against empty samples list (ZeroDivisionError)'
    });
    assert.strictEqual(pyDoc.isDirty, false, 'service.py stays clean');
    const service = getCommentServiceForTesting();
    const pyComments = service.getComments(pyDoc);
    assert.strictEqual(pyComments.length, 1);
    assert.strictEqual(pyComments[0].anchor.text, 'sum(samples) / len(samples)');
    assert.strictEqual(
      getInlineCommentControllerForTesting().getThreadCount(pyUri),
      1,
      'Inline comment thread created for .py file'
    );

    // Git diff URI maps to the exact same canonical store key as the working file
    const gitUri = vscode.Uri.parse(`git:${pyPath}?ref=HEAD`);
    assert.strictEqual(toCanonicalStoreKey(gitUri), pyUri.toString());
    assert.strictEqual(
      service.getCommentsForUri(gitUri)[0]?.content,
      'Guard against empty samples list (ZeroDivisionError)'
    );
  });

  // Topology: .rs (Rust), .cfg (config), and .toml (TOML) files in TextEditor -> selection CodeLens + addComment + inline threads
  // Expected: .rs, .cfg, and .toml files support full commenting, CodeLens, inline threads, and clean SQLite persistence.
  test('Txt 23: Universal commenting on .rs (Rust), .cfg (configuration), and .toml (TOML) files', async () => {
    const rsPath = path.join(tempDir, 'lib.rs');
    fs.writeFileSync(
      rsPath,
      'pub fn parse_header(buf: &[u8]) -> Option<usize> {\n    buf.first().map(|&b| b as usize)\n}\n',
      'utf-8'
    );
    const cfgPath = path.join(tempDir, 'server.cfg');
    fs.writeFileSync(
      cfgPath,
      '[network]\nmax_connections = 1024\ntimeout_ms = 5000\n',
      'utf-8'
    );
    const tomlPath = path.join(tempDir, 'Cargo.toml');
    fs.writeFileSync(
      tomlPath,
      '[package]\nname = "omnicomment-rs"\nversion = "0.3.5"\nedition = "2021"\n',
      'utf-8'
    );

    const lensProvider = getSelectionCodeLensProviderForTesting();
    const service = getCommentServiceForTesting();

    // 1. Test .rs file
    const rsUri = vscode.Uri.file(rsPath);
    const rsDoc = await vscode.workspace.openTextDocument(rsUri);
    const rsEditor = await vscode.window.showTextDocument(rsDoc);
    rsEditor.selection = new vscode.Selection(new vscode.Position(1, 4), new vscode.Position(1, 36));
    lensProvider.setTargetForTesting(rsEditor);
    assert.strictEqual(lensProvider.provideCodeLenses(rsDoc).length, 1, 'CodeLens works on .rs file');

    await vscode.commands.executeCommand('omnicomment.addComment', {
      uri: rsUri,
      content: 'Validate header magic byte before casting'
    });
    assert.strictEqual(rsDoc.isDirty, false, 'lib.rs stays clean');
    const rsComments = service.getComments(rsDoc);
    assert.strictEqual(rsComments.length, 1);
    assert.strictEqual(rsComments[0].anchor.text, 'buf.first().map(|&b| b as usize)');
    assert.strictEqual(
      getInlineCommentControllerForTesting().getThreadCount(rsUri),
      1,
      'Inline comment thread created for .rs file'
    );

    // 2. Test .cfg file
    const cfgUri = vscode.Uri.file(cfgPath);
    const cfgDoc = await vscode.workspace.openTextDocument(cfgUri);
    const cfgEditor = await vscode.window.showTextDocument(cfgDoc);
    cfgEditor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 22));
    lensProvider.setTargetForTesting(cfgEditor);
    assert.strictEqual(lensProvider.provideCodeLenses(cfgDoc).length, 1, 'CodeLens works on .cfg file');

    await vscode.commands.executeCommand('omnicomment.addComment', {
      uri: cfgUri,
      content: 'Raise max_connections to 4096 for production'
    });
    assert.strictEqual(cfgDoc.isDirty, false, 'server.cfg stays clean');
    const cfgComments = service.getComments(cfgDoc);
    assert.strictEqual(cfgComments.length, 1);
    assert.strictEqual(cfgComments[0].anchor.text, 'max_connections = 1024');
    assert.strictEqual(
      getInlineCommentControllerForTesting().getThreadCount(cfgUri),
      1,
      'Inline comment thread created for .cfg file'
    );

    // 3. Test .toml file
    const tomlUri = vscode.Uri.file(tomlPath);
    const tomlDoc = await vscode.workspace.openTextDocument(tomlUri);
    const tomlEditor = await vscode.window.showTextDocument(tomlDoc);
    tomlEditor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 23));
    lensProvider.setTargetForTesting(tomlEditor);
    assert.strictEqual(lensProvider.provideCodeLenses(tomlDoc).length, 1, 'CodeLens works on .toml file');

    await vscode.commands.executeCommand('omnicomment.addComment', {
      uri: tomlUri,
      content: 'Verify crate name before publishing'
    });
    assert.strictEqual(tomlDoc.isDirty, false, 'Cargo.toml stays clean');
    const tomlComments = service.getComments(tomlDoc);
    assert.strictEqual(tomlComments.length, 1);
    assert.strictEqual(tomlComments[0].anchor.text, 'name = "omnicomment-rs"');
    assert.strictEqual(
      getInlineCommentControllerForTesting().getThreadCount(tomlUri),
      1,
      'Inline comment thread created for .toml file'
    );
  });

  // Topology: select text in .txt -> execute omnicomment.addComment (no preset content) -> inline draft thread box -> inlineReplyComment
  // Expected: Selecting text and clicking Add Comment opens an inline draft CommentThread box directly in the editor; submitting via inlineReplyComment anchors to the exact selection and disposes the draft thread.
  test('Txt 24: Selecting text and invoking Add Comment opens an inline draft comment box in the editor', async () => {
    const txtPath = path.join(tempDir, 'inline-draft-box.txt');
    fs.writeFileSync(
      txtPath,
      'First line\nSelect this exact phrase to comment inline\nThird line\n',
      'utf-8'
    );
    const txtUri = vscode.Uri.file(txtPath);
    const txtDoc = await vscode.workspace.openTextDocument(txtUri);
    const txtEditor = await vscode.window.showTextDocument(txtDoc);

    // Select "exact phrase" on line 1 (chars 12..24)
    txtEditor.selection = new vscode.Selection(new vscode.Position(1, 12), new vscode.Position(1, 24));
    const inlineController = getInlineCommentControllerForTesting();
    assert.strictEqual(inlineController.hasDraftThread(txtUri), false);

    // Invoke omnicomment.addComment without preset content (simulates clicking CodeLens or pressing Ctrl+Shift+M)
    await vscode.commands.executeCommand('omnicomment.addComment', { uri: txtUri });

    const draftThread = inlineController.getDraftThread(txtUri);
    assert.ok(draftThread, 'An inline draft CommentThread box must open in the editor');
    assert.strictEqual(draftThread!.collapsibleState, vscode.CommentThreadCollapsibleState.Expanded);
    assert.ok(
      draftThread!.label?.includes('exact phrase'),
      `Draft thread label should display selected phrase, got: ${draftThread!.label}`
    );

    // Submit the comment via the inline thread's Submit button (omnicomment.inlineReplyComment)
    await vscode.commands.executeCommand('omnicomment.inlineReplyComment', {
      thread: draftThread,
      text: 'Submitted from the dedicated inline comment box!'
    });

    assert.strictEqual(inlineController.hasDraftThread(txtUri), false, 'Draft thread disposed after submit');
    const savedComments = getCommentServiceForTesting().getComments(txtDoc);
    assert.strictEqual(savedComments.length, 1);
    assert.strictEqual(savedComments[0].anchor.text, 'exact phrase');
    assert.strictEqual(savedComments[0].content, 'Submitted from the dedicated inline comment box!');
    assert.strictEqual(inlineController.getThreadCount(txtUri), 1, 'Saved comment thread is now rendered inline');
  });

  // Topology: open draft box -> toggle show/hide -> Cancel button & Esc key -> click commented text to toggle show/hide
  // Expected: Cancel button and Esc dismiss draft/expanded boxes; clicking selected/commented text toggles show/hide.
  test('Txt 25: Cancel button, Esc dismiss, and click-to-toggle show/hide on selected and commented text', async () => {
    const txtPath = path.join(tempDir, 'cancel-and-toggle.txt');
    fs.writeFileSync(
      txtPath,
      'Header line\nToggle this selected phrase in editor\nFooter line\n',
      'utf-8'
    );
    const txtUri = vscode.Uri.file(txtPath);
    const txtDoc = await vscode.workspace.openTextDocument(txtUri);
    const txtEditor = await vscode.window.showTextDocument(txtDoc);
    const inlineController = getInlineCommentControllerForTesting();

    // 1. Select "selected phrase" on line 1 (chars 12..27) and open draft box
    txtEditor.selection = new vscode.Selection(new vscode.Position(1, 12), new vscode.Position(1, 27));
    await vscode.commands.executeCommand('omnicomment.addComment', { uri: txtUri });
    assert.strictEqual(inlineController.hasDraftThread(txtUri), true, 'Draft box opened');

    // 2. Invoking addComment again on the same selection toggles the draft box closed
    await vscode.commands.executeCommand('omnicomment.addComment', { uri: txtUri });
    assert.strictEqual(inlineController.hasDraftThread(txtUri), false, 'Draft box toggled closed');

    // 3. Re-open draft box and click Cancel button (omnicomment.inlineCancelComment with CommentReply arg)
    await vscode.commands.executeCommand('omnicomment.addComment', { uri: txtUri });
    const draft = inlineController.getDraftThread(txtUri);
    assert.ok(draft, 'Draft box reopened');
    await vscode.commands.executeCommand('omnicomment.inlineCancelComment', {
      thread: draft,
      text: 'discarded draft'
    });
    assert.strictEqual(inlineController.hasDraftThread(txtUri), false, 'Cancel button disposed draft box');

    // 4. Re-open draft box, toggle collapse via click on selected text, then press Esc when empty (dismisses)
    await vscode.commands.executeCommand('omnicomment.addComment', { uri: txtUri });
    assert.strictEqual(
      inlineController.toggleDraftThreadCollapse(txtUri),
      vscode.CommentThreadCollapsibleState.Collapsed,
      'Click on selected text collapses draft box'
    );
    assert.strictEqual(
      inlineController.toggleDraftThreadCollapse(txtUri),
      vscode.CommentThreadCollapsibleState.Expanded,
      'Click on selected text again expands draft box'
    );
    await vscode.commands.executeCommand('omnicomment.inlineCancelComment');
    assert.strictEqual(inlineController.hasDraftThread(txtUri), false, 'Esc dismissed empty draft box');

    // 4b. Re-open draft box, type unposted text, and press Esc -> hides (collapses) draft box without losing text
    await vscode.commands.executeCommand('omnicomment.addComment', { uri: txtUri });
    inlineController.setDraftInputText(txtUri, 'unposted draft text');
    await vscode.commands.executeCommand('omnicomment.inlineCancelComment');
    assert.strictEqual(
      inlineController.hasDraftThread(txtUri),
      true,
      'Esc keeps draft thread when user has typed unposted text'
    );
    assert.strictEqual(
      inlineController.getDraftThread(txtUri)?.collapsibleState,
      vscode.CommentThreadCollapsibleState.Collapsed,
      'Esc hides (collapses) draft box when unposted text is present'
    );
    assert.strictEqual(
      inlineController.getDraftInputText(txtUri),
      'unposted draft text',
      'Unposted draft text is preserved after Esc'
    );
    inlineController.disposeDraftThread(txtUri);

    // 5. Save a real comment and verify clicking on commented text toggles show/hide and Esc collapses it
    await vscode.commands.executeCommand('omnicomment.addComment', {
      uri: txtUri,
      content: 'Persisted comment for toggle test'
    });
    const saved = getCommentServiceForTesting().getComments(txtDoc);
    assert.strictEqual(saved.length, 1);
    const commentId = saved[0].id;
    assert.strictEqual(
      inlineController.getCommentThreadState(txtUri, commentId),
      vscode.CommentThreadCollapsibleState.Expanded
    );

    // Click on commented text toggles Expanded -> Collapsed -> Expanded
    assert.strictEqual(
      inlineController.toggleCommentThreadById(txtUri, commentId),
      vscode.CommentThreadCollapsibleState.Collapsed
    );
    assert.strictEqual(
      inlineController.toggleCommentThreadById(txtUri, commentId),
      vscode.CommentThreadCollapsibleState.Expanded
    );

    // Pressing Esc collapses the expanded comment thread
    await vscode.commands.executeCommand('omnicomment.inlineCancelComment');
    assert.strictEqual(
      inlineController.getCommentThreadState(txtUri, commentId),
      vscode.CommentThreadCollapsibleState.Collapsed
    );
  });

  // Topology: comment in .txt -> click curved left arrow (inlineReplyToComment) -> OmniCommentDraftReplyItem (CommentMode.Editing) -> inlineSubmitDraftReply / inlineCancelDraftReply
  // Expected: Clicking ↩ opens an inline draft reply box inside the thread (not a top-of-window modal); Submit saves with inReplyTo; Cancel/Esc closes the draft reply box.
  test('Txt 26: Clicking Reply (curved left arrow) in .txt opens an inline draft reply box inside the thread', async () => {
    const txtPath = path.join(tempDir, 'inline-reply-arrow.txt');
    fs.writeFileSync(
      txtPath,
      'Header\nTarget line for curved arrow reply\nFooter\n',
      'utf-8'
    );
    const txtUri = vscode.Uri.file(txtPath);
    const txtDoc = await vscode.workspace.openTextDocument(txtUri);
    const txtEditor = await vscode.window.showTextDocument(txtDoc);
    const inlineController = getInlineCommentControllerForTesting();

    txtEditor.selection = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 11));
    await vscode.commands.executeCommand('omnicomment.addComment', {
      uri: txtUri,
      content: 'Initial question on target line'
    });

    const comments = getCommentServiceForTesting().getComments(txtDoc);
    assert.strictEqual(comments.length, 1);
    const root = comments[0];
    const rootItem = new OmniCommentInlineItem(
      root.id,
      undefined,
      root.content,
      root.author,
      root.createdAt
    );

    // 1. Click curved left arrow (VS Code passes (commentItem, thread)) -> opens inline draft reply
    await vscode.commands.executeCommand('omnicomment.inlineReplyToComment', rootItem, {
      uri: txtUri,
      comments: []
    });
    const pending = inlineController.getPendingDraftReply(root.id);
    assert.ok(pending, 'Pending draft reply opened inline');
    assert.strictEqual(pending!.targetId, root.id);

    // 2. Clicking curved left arrow again on the same item toggles the inline draft reply closed
    await vscode.commands.executeCommand('omnicomment.inlineReplyToComment', rootItem, {
      uri: txtUri,
      comments: []
    });
    assert.strictEqual(inlineController.getPendingDraftReply(root.id), undefined, 'Toggled closed');

    // 3. Re-open inline draft reply and submit via omnicomment.inlineSubmitDraftReply
    await vscode.commands.executeCommand('omnicomment.inlineReplyToComment', rootItem, {
      uri: txtUri,
      comments: []
    });
    const draftItem = new OmniCommentDraftReplyItem(
      root.id,
      root.id,
      root.author,
      'Initial question on target line'
    );
    draftItem.body = 'Inline reply submitted from curved left arrow!';
    await vscode.commands.executeCommand('omnicomment.inlineSubmitDraftReply', draftItem);

    assert.strictEqual(
      inlineController.getPendingDraftReply(root.id),
      undefined,
      'Draft reply cleared after submit'
    );
    const updated = getCommentServiceForTesting().getComments(txtDoc)[0];
    assert.strictEqual(updated.replies?.length, 1);
    assert.strictEqual(updated.replies![0].content, 'Inline reply submitted from curved left arrow!');
    assert.strictEqual(updated.replies![0].inReplyTo, root.id);
  });
});
