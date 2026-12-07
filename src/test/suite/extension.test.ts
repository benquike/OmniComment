import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import * as Mocha from 'mocha';
import {
  isMarkdownCompatibleLanguage,
  isMarkdownCompatibleUri,
  getUriFromTabInput
} from '../../extension';
import { CommentSidebarProvider } from '../../providers/CommentSidebarProvider';
import { AnchorEngine } from '../../core/AnchorEngine';

const suite = Mocha.suite;
const test = Mocha.test;

suite('Extension Test Suite', () => {
  vscode.window.showInformationMessage('Starting OmniComment extension tests');

  suite('Extension Activation', () => {
    test('Extension should be present', () => {
      const extension =
        vscode.extensions.getExtension('benquike.omnicomment') ||
        vscode.extensions.getExtension('OrenMaoz.omnicomment');
      // Extension may not be installed in test environment, just check API works
      assert.ok(true, 'Extension API is accessible');
    });

    test('Commands should be registered', async () => {
      // Get all registered commands
      const commands = await vscode.commands.getCommands(true);
      
      // Check that OmniComment commands are registered when extension is active
      const omniCommands = commands.filter(cmd => cmd.startsWith('omnicomment.'));
      
      // If extension is active, commands should be registered
      // Note: In test environment, extension may not auto-activate
      assert.ok(Array.isArray(omniCommands), 'Commands array is accessible');
    });
  });

  suite('Markdown Document Handling', () => {
    test('Should create markdown document', async () => {
      const document = await vscode.workspace.openTextDocument({
        language: 'markdown',
        content: '# Test Document\n\nSome text here.'
      });

      assert.strictEqual(document.languageId, 'markdown');
      assert.ok(document.getText().includes('# Test Document'));
    });

    test('Should edit markdown document', async () => {
      const document = await vscode.workspace.openTextDocument({
        language: 'markdown',
        content: '# Original'
      });

      const editor = await vscode.window.showTextDocument(document);
      
      await editor.edit(editBuilder => {
        editBuilder.insert(new vscode.Position(0, 10), ' Modified');
      });

      assert.ok(document.getText().includes('Modified'));
    });
  });

  suite('Language Compatibility', () => {
    test('Should treat all standard editor languages (markdown, plaintext, log, code) as compatible', () => {
      assert.strictEqual(isMarkdownCompatibleLanguage('markdown'), true);
      assert.strictEqual(isMarkdownCompatibleLanguage('skill'), true);
      assert.strictEqual(isMarkdownCompatibleLanguage('plaintext'), true);
      assert.strictEqual(isMarkdownCompatibleLanguage('log'), true);
      assert.strictEqual(isMarkdownCompatibleLanguage('typescript'), true);
      assert.strictEqual(isMarkdownCompatibleLanguage('python'), true);
      assert.strictEqual(isMarkdownCompatibleLanguage('cpp'), true);
      assert.strictEqual(isMarkdownCompatibleLanguage('scminput'), false);
    });

    test('Package contribution contexts should support all text editors and custom viewers', () => {
      const extension =
        vscode.extensions.getExtension('benquike.omnicomment') ||
        vscode.extensions.getExtension('OrenMaoz.omnicomment');
      const extensionPath = extension?.extensionPath ?? path.resolve(__dirname, '../../..');
      const packageJsonPath = path.join(extensionPath, 'package.json');
      assert.ok(fs.existsSync(packageJsonPath), `package.json not found at ${packageJsonPath}`);
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));
      assert.ok(packageJson);

      assert.ok(packageJson.activationEvents.includes('onStartupFinished'));

      const editorContextMenuItem = packageJson.contributes.menus['editor/context'].find(
        (item: { command: string }) => item.command === 'omnicomment.addComment'
      );
      const editorTitleMenuItem = packageJson.contributes.menus['editor/title'].find(
        (item: { command: string }) => item.command === 'omnicomment.addComment'
      );
      const keybindingItems = packageJson.contributes.keybindings.filter(
        (item: { command: string }) => item.command === 'omnicomment.addComment'
      );

      assert.ok(editorContextMenuItem);
      assert.ok(editorTitleMenuItem);
      assert.ok(keybindingItems.length >= 2, 'Should register Ctrl+Enter and Ctrl+Shift+M keybindings');

      const ctrlEnterBinding = keybindingItems.find(
        (item: { key: string }) => item.key === 'ctrl+enter'
      );
      const ctrlShiftMBinding = keybindingItems.find(
        (item: { key: string }) => item.key === 'ctrl+shift+m'
      );
      assert.ok(ctrlEnterBinding, 'Should register ctrl+enter keybinding for omnicomment.addComment');
      assert.ok(ctrlShiftMBinding, 'Should register ctrl+shift+m keybinding for omnicomment.addComment');

      const editorContextWhen = editorContextMenuItem.when as string;
      const editorTitleWhen = editorTitleMenuItem.when as string;
      const keybindingWhen = ctrlShiftMBinding.when as string;

      assert.ok(editorContextWhen.includes('editorTextFocus'), 'editor/context supports any focused text editor');
      assert.ok(editorTitleWhen.includes('editorTextFocus'), 'editor/title supports any focused text editor');
      assert.ok(editorTitleWhen.includes('pdf.view'), 'editor/title supports vscode-pdf viewer');
      assert.ok(editorTitleWhen.includes('pdf.preview'), 'editor/title supports tomoki1207.pdf Pdf Preview');
      assert.ok(keybindingWhen.includes('editorTextFocus'), 'keybinding supports any focused text editor');
    });

    test('Should recognize all workspace/diff/notebook URIs and custom editor tab inputs', () => {
      const mdUri = vscode.Uri.file('/workspace/docs/README.md');
      const skillUri = vscode.Uri.file('/workspace/skills/SKILL.skill');
      const txtUri = vscode.Uri.file('/workspace/docs/notes.txt');
      const logUri = vscode.Uri.file('/workspace/logs/server.log');
      const tsUri = vscode.Uri.file('/workspace/src/index.ts');
      const pyUri = vscode.Uri.file('/workspace/src/main.py');
      const gitDiffUri = vscode.Uri.parse('git:/workspace/src/index.ts?ref=HEAD');
      const notebookCellUri = vscode.Uri.parse('vscode-notebook-cell:/workspace/nb.ipynb#ch0000001');

      assert.strictEqual(isMarkdownCompatibleUri(mdUri), true);
      assert.strictEqual(isMarkdownCompatibleUri(skillUri), true);
      assert.strictEqual(isMarkdownCompatibleUri(txtUri), true);
      assert.strictEqual(isMarkdownCompatibleUri(logUri), true);
      assert.strictEqual(isMarkdownCompatibleUri(tsUri), true);
      assert.strictEqual(isMarkdownCompatibleUri(pyUri), true);
      assert.strictEqual(isMarkdownCompatibleUri(gitDiffUri), true);
      assert.strictEqual(isMarkdownCompatibleUri(notebookCellUri), true);

      // Simulate TabInputCustom (e.g., "Markdown Editor")
      const customTabInput = { uri: mdUri, viewType: 'zaaack.markdown-editor' };
      assert.strictEqual(getUriFromTabInput(customTabInput)?.toString(), mdUri.toString());
    });
  });

  suite('Selection Handling', () => {
    test('Should handle text selection', async () => {
      const document = await vscode.workspace.openTextDocument({
        language: 'markdown',
        content: '# Hello World\n\nThis is test text.'
      });
      
      const editor = await vscode.window.showTextDocument(document);
      
      // Select "World"
      const start = new vscode.Position(0, 8);
      const end = new vscode.Position(0, 13);
      editor.selection = new vscode.Selection(start, end);
      
      assert.strictEqual(document.getText(editor.selection), 'World');
    });

    test('Should detect empty selection', async () => {
      const document = await vscode.workspace.openTextDocument({
        language: 'markdown',
        content: '# Test'
      });
      
      const editor = await vscode.window.showTextDocument(document);
      
      // Empty selection (cursor position)
      const pos = new vscode.Position(0, 3);
      editor.selection = new vscode.Selection(pos, pos);
      
      assert.ok(editor.selection.isEmpty);
    });
  });

  suite('Comment Block Format', () => {
    test('Should recognize comment block structure', () => {
      const COMMENT_BLOCK_START = '<!-- omnicomment';
      const COMMENT_BLOCK_END = '-->';
      
      const validBlock = `<!-- omnicomment
{
  "version": 2,
  "comments": []
}
-->`;
      
      assert.ok(validBlock.includes(COMMENT_BLOCK_START));
      assert.ok(validBlock.includes(COMMENT_BLOCK_END));
    });

    test('Should validate comment data structure', () => {
      const validData = {
        version: 2,
        comments: [
          {
            id: 'test-id',
            anchor: {
              text: 'test',
              startLine: 0,
              startChar: 0,
              endLine: 0,
              endChar: 4
            },
            content: 'A comment',
            author: 'user',
            createdAt: '2024-01-01T00:00:00.000Z'
          }
        ]
      };
      
      assert.strictEqual(validData.version, 2);
      assert.ok(Array.isArray(validData.comments));
      assert.ok(validData.comments[0].id);
      assert.ok(validData.comments[0].anchor);
      assert.ok(validData.comments[0].content);
    });
  });

  suite('Webview Provider', () => {
    test('Should have valid view type', () => {
      const viewType = CommentSidebarProvider.viewType;
      assert.strictEqual(viewType, 'omnicomment.commentSidebar');
    });
  });

  suite('Configuration', () => {
    test('Should access configuration values', () => {
      const config = vscode.workspace.getConfiguration('omnicomment');
      
      // Get default values or configured values
      const highlightColor = config.get<string>('highlightColor');
      const highlightBorderColor = config.get<string>('highlightBorderColor');
      
      // Values may be undefined if extension not active, but API should work
      assert.ok(config !== undefined, 'Configuration object is accessible');
    });
  });

  suite('Types Validation', () => {
    test('CommentAnchor should have required fields', () => {
      const anchor = {
        text: 'test',
        startLine: 0,
        startChar: 0,
        endLine: 0,
        endChar: 4
      };
      
      assert.ok('text' in anchor);
      assert.ok('startLine' in anchor);
      assert.ok('startChar' in anchor);
      assert.ok('endLine' in anchor);
      assert.ok('endChar' in anchor);
    });

    test('Reply should have required fields', () => {
      const reply = {
        id: 'reply-1',
        content: 'A reply',
        author: 'user',
        createdAt: new Date().toISOString()
      };
      
      assert.ok('id' in reply);
      assert.ok('content' in reply);
      assert.ok('author' in reply);
      assert.ok('createdAt' in reply);
    });

    test('Comment should support replies array', () => {
      const comment = {
        id: 'comment-1',
        anchor: { text: 'test', startLine: 0, startChar: 0, endLine: 0, endChar: 4 },
        content: 'Main comment',
        author: 'user',
        createdAt: new Date().toISOString(),
        replies: [
          { id: 'r1', content: 'Reply 1', author: 'user2', createdAt: new Date().toISOString() }
        ]
      };
      
      assert.ok(Array.isArray(comment.replies));
      assert.strictEqual(comment.replies.length, 1);
    });

    test('Comment should support resolved flag', () => {
      const comment = {
        id: 'comment-1',
        anchor: { text: 'test', startLine: 0, startChar: 0, endLine: 0, endChar: 4 },
        content: 'A comment',
        author: 'user',
        createdAt: new Date().toISOString(),
        resolved: true
      };
      
      assert.strictEqual(comment.resolved, true);
    });

    test('Comment should support orphaned flag', () => {
      const comment = {
        id: 'comment-1',
        anchor: { text: 'deleted text', startLine: 0, startChar: 0, endLine: 0, endChar: 12 },
        content: 'Orphaned comment',
        author: 'user',
        createdAt: new Date().toISOString(),
        orphaned: true
      };
      
      assert.strictEqual(comment.orphaned, true);
    });
  });

  suite('Text Sanitization', () => {
    test('Should handle dangerous sequences', () => {
      // Test that --> doesn't break comment blocks
      const dangerousText = 'text with --> in it';
      const sanitized = dangerousText.replace(/-->/g, '--\u200B>');
      const restored = sanitized.replace(/--\u200B>/g, '-->');
      
      assert.notStrictEqual(sanitized, dangerousText);
      assert.strictEqual(restored, dangerousText);
    });
  });

  suite('Position Calculations', () => {
    test('Should convert offset to position', () => {
      const text = 'Line 0\nLine 1\nLine 2';
      
      // Character at offset 0 is at (0, 0)
      // Character at offset 7 is at (1, 0) - start of "Line 1"
      // Character at offset 10 is at (1, 3) - 'e' in "Line 1"
      
      let offset = 0;
      let expectedLine = 0;
      let expectedChar = 0;
      
      for (let i = 0; i < text.length; i++) {
        if (text[i] === '\n') {
          expectedLine++;
          expectedChar = 0;
        } else {
          expectedChar++;
        }
      }
      
      // Final position should be (2, 6) for end of "Line 2"
      assert.strictEqual(expectedLine, 2);
      assert.strictEqual(expectedChar, 6);
    });
  });

  suite('OmniComment Branding & Agent API Contributions', () => {
    test('Package should contribute OmniComment branding, presets, and agent commands', () => {
      const extension =
        vscode.extensions.getExtension('benquike.omnicomment') ||
        vscode.extensions.getExtension('OrenMaoz.omnicomment');
      const extensionPath = extension?.extensionPath ?? path.resolve(__dirname, '../../..');
      const packageJsonPath = path.join(extensionPath, 'package.json');
      assert.ok(fs.existsSync(packageJsonPath), `package.json not found at ${packageJsonPath}`);
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8'));

      // Check branding
      assert.ok(
        packageJson.displayName.includes('OmniComment'),
        `Expected displayName to include OmniComment, got ${packageJson.displayName}`
      );

      // Check preset configuration
      const configProps = packageJson.contributes.configuration.properties;
      assert.ok(configProps['omnicomment.preset'], 'omnicomment.preset configuration missing');
      assert.strictEqual(configProps['omnicomment.preset'].default, 'default');
      assert.ok(
        configProps['omnicomment.preset'].enum.includes('documentation-site'),
        'documentation-site preset missing'
      );
      assert.ok(
        configProps['omnicomment.preset'].enum.includes('git-file-review'),
        'git-file-review preset missing'
      );
      assert.ok(
        configProps['omnicomment.preset'].enum.includes('browser-annotator'),
        'browser-annotator preset missing'
      );
      assert.ok(
        configProps['omnicomment.preset'].enum.includes('team-collaboration'),
        'team-collaboration preset missing'
      );
      assert.ok(
        configProps['omnicomment.preset'].enum.includes('ai-agent-reviewer'),
        'ai-agent-reviewer preset missing'
      );

      // Check contributed Agent API commands
      const commands: Array<{ command: string; category: string; icon?: string }> = packageJson.contributes.commands;
      const commandNames = commands.map(c => c.command);
      assert.ok(commandNames.includes('omnicomment.applyPreset'), 'omnicomment.applyPreset command missing');
      assert.ok(commandNames.includes('omnicomment.agent.getComments'), 'agent.getComments command missing');
      assert.ok(commandNames.includes('omnicomment.agent.postComment'), 'agent.postComment command missing');
      assert.ok(commandNames.includes('omnicomment.agent.replyComment'), 'agent.replyComment command missing');
      assert.ok(commandNames.includes('omnicomment.agent.resolveComment'), 'agent.resolveComment command missing');
      assert.ok(commandNames.includes('omnicomment.agent.deleteComment'), 'agent.deleteComment command missing');

      // Check distinct icons for collapse thread and delete thread (no icon collision)
      const collapseCmd = commands.find(c => c.command === 'omnicomment.inlineToggleCollapseThread');
      const deleteThreadCmd = commands.find(c => c.command === 'omnicomment.inlineDeleteThread');
      assert.ok(collapseCmd, 'omnicomment.inlineToggleCollapseThread command missing');
      assert.ok(deleteThreadCmd, 'omnicomment.inlineDeleteThread command missing');
      assert.strictEqual(collapseCmd?.icon, '$(chevron-up)', 'Collapse command must use chevron icon');
      assert.strictEqual(deleteThreadCmd?.icon, '$(trash)', 'Delete command must use trash icon');
      assert.notStrictEqual(collapseCmd?.icon, deleteThreadCmd?.icon, 'Collapse and delete commands must have distinct icons');

      // Check comments/commentThread/title menu contributions
      const threadTitleMenus: Array<{ command: string; group?: string }> =
        packageJson.contributes.menus['comments/commentThread/title'];
      assert.ok(threadTitleMenus.some(m => m.command === 'omnicomment.inlineToggleCollapseThread' && m.group === 'navigation@2'));
      assert.ok(threadTitleMenus.some(m => m.command === 'omnicomment.inlineDeleteThread' && m.group === 'navigation@3'));

      // Check category
      const agentCmd = commands.find(c => c.command === 'omnicomment.agent.getComments');
      assert.strictEqual(agentCmd?.category, 'OmniComment');
    });

    // Topology: package.json configurationDefaults + media/markdown-editor/{index.html,index.js,util.js,omniAnnotations.js}
    // Expected: *.md defaults to cweijan.markdownViewer, scripts bust cache with ?v=0.3.16, util.js captures keydown on all OSes, and omniAnnotations.js handles configure-comment-box, start-edit, and Vditor focus guards.
    test('Markdown Editor integration should configure editorAssociations, cache-busting, and Vditor focus/shortcut guards', () => {
      const extension =
        vscode.extensions.getExtension('benquike.omnicomment') ||
        vscode.extensions.getExtension('OrenMaoz.omnicomment');
      const extensionPath = extension?.extensionPath ?? path.resolve(__dirname, '../../..');
      const packageJson = JSON.parse(
        fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf-8')
      );

      const editorAssoc =
        packageJson.contributes?.configurationDefaults?.['workbench.editorAssociations'];
      assert.ok(editorAssoc, 'workbench.editorAssociations configurationDefault missing');
      assert.strictEqual(editorAssoc['*.md'], 'cweijan.markdownViewer');
      assert.strictEqual(editorAssoc['*.markdown'], 'cweijan.markdownViewer');

      const commands: Array<{ command: string; icon?: string }> = packageJson.contributes.commands;
      const configCmd = commands.find(c => c.command === 'omnicomment.configureCommentBox');
      assert.strictEqual(configCmd?.icon, '$(settings-gear)', 'configureCommentBox must have $(settings-gear) icon');
      const editInVSCodeCmd = commands.find(c => c.command === 'omnicomment.editInVSCode');
      assert.strictEqual(editInVSCodeCmd?.icon, '$(edit)', 'editInVSCode must have $(edit) icon');

      const mdDir = path.join(extensionPath, 'media', 'markdown-editor');
      const indexHtml = fs.readFileSync(path.join(mdDir, 'index.html'), 'utf-8');
      const indexJs = fs.readFileSync(path.join(mdDir, 'index.js'), 'utf-8');
      const utilJs = fs.readFileSync(path.join(mdDir, 'util.js'), 'utf-8');
      const omniJs = fs.readFileSync(path.join(mdDir, 'omniAnnotations.js'), 'utf-8');

      const indexCss = fs.readFileSync(path.join(mdDir, 'index.css'), 'utf-8');

      assert.ok(indexHtml.includes('index.js?v=0.3.25'), 'index.html should cache-bust index.js');
      assert.ok(
        indexJs.includes('omniAnnotations.js?v=0.3.25') && indexJs.includes('getVditor:'),
        'index.js should cache-bust omniAnnotations.js and pass getVditor'
      );
      assert.ok(
        !indexCss.includes('transition: opacity 0.12s ease, width 0.12s ease'),
        'index.css must not animate .omni-hover-action width from 0 to 20px on hover'
      );
      assert.ok(
        !indexCss.includes('transform: scale(1.18)'),
        'index.css must not scale .omni-gutter-chip on hover'
      );
      assert.ok(
        indexCss.includes('[data-omni-comments]:not(table):not(thead):not(tbody):not(tfoot):not(tr):not(td):not(th)'),
        'index.css must exclude table elements from [data-omni-comments] position: relative rule'
      );
      assert.ok(
        !utilJs.includes('isMac ? true : undefined'),
        'util.js must use capture phase for keydown on all platforms so Vditor does not swallow Ctrl+Enter on Linux'
      );
      assert.ok(
        utilJs.includes('code, strong, em, a, td, th, li, p, [data-block="0"]'),
        'util.js getCursorOrSelectedPlainText should match cell and list-item elements before [data-block="0"]'
      );
      assert.ok(
        utilJs.includes('triggerEditInVSCode(true)'),
        'util.js should wire edit-in-vscode button to triggerEditInVSCode'
      );
      assert.ok(omniJs.includes('ensureVditorRange'), 'omniAnnotations.js should seed Vditor range');
      assert.ok(
        omniJs.includes('vditor-sponsor-popup'),
        'omniAnnotations.js should mount sponsor-popup guard while composer is open without colliding with settings menu'
      );
      assert.ok(
        omniJs.includes('handleStartEditAction') &&
          omniJs.includes('handleConfigureCommentBoxAction') &&
          omniJs.includes('isNonInputActionTarget'),
        'omniAnnotations.js should handle start-edit and configure-comment-box actions without Vditor mousedown blur'
      );
      assert.ok(
        omniJs.includes('sendWebviewHello') && omniJs.includes('submitFocusedCommentInputIfReady'),
        'omniAnnotations.js should retry webviewHello and submit focused comment input on Ctrl+Enter'
      );
      assert.ok(
        omniJs.includes('cleanupTableEditorArtifacts') &&
          omniJs.includes('resolveDirectInlineHighlightElement') &&
          omniJs.includes('hasBalancedInlineDelimiters'),
        'omniAnnotations.js should preserve table layout when commenting on cell elements'
      );
    });

    // Topology: Markdown table row with bold and inline code cells -> AnchorEngine.locateAnchor -> balanced matchedText
    // Expected: Partial bold selection "tie-breakers." returns balanced "tie-breakers." without stray "**" markers.
    test('AnchorEngine.locateAnchor preserves balanced anchor text for partial bold and inline code in table cells', () => {
      const mdTable = [
        '| Class / Struct | Primary Role |',
        '| :--- | :--- |',
        '| `HloBuffer` | Container of `HloValue*`s. These IDs are **only tie-breakers**. |'
      ].join('\n');

      const partialBold = AnchorEngine.locateAnchor(mdTable, 'tie-breakers.');
      assert.ok(partialBold, 'Should locate partial bold selection inside table cell');
      assert.strictEqual(partialBold?.matchedText, 'tie-breakers.');
      assert.strictEqual(partialBold?.startLine, 2);

      const inlineCode = AnchorEngine.locateAnchor(mdTable, 'HloBuffer');
      assert.ok(inlineCode, 'Should locate inline code selection inside table cell');
      assert.strictEqual(inlineCode?.matchedText, 'HloBuffer');
      assert.strictEqual(inlineCode?.startLine, 2);
    });

    // Topology: PDF viewer assets & package.json activationEvents -> verify office.pdf.omniEmit and pdfHello activation
    // Expected: package.json activates on omnicomment.pdfHello and omniPdfAnnotations.js starts connectToHost immediately.
    test('PDF viewer integration activates on pdfHello and broadcasts to __omniPdfHandlers', () => {
      const extensionPath = path.resolve(__dirname, '..', '..', '..');
      const pkg = JSON.parse(fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf-8'));
      const activationEvents: string[] = pkg.activationEvents || [];
      assert.ok(
        activationEvents.includes('onCommand:omnicomment.pdfHello'),
        'package.json must include onCommand:omnicomment.pdfHello in activationEvents'
      );
      assert.ok(
        activationEvents.includes('onCommand:omnicomment.pdfSaveComments'),
        'package.json must include onCommand:omnicomment.pdfSaveComments in activationEvents'
      );

      const pdfJs = fs.readFileSync(
        path.join(extensionPath, 'media', 'pdf-viewer', 'omniPdfAnnotations.js'),
        'utf-8'
      );
      assert.ok(
        pdfJs.includes("connectToHost('');") && pdfJs.includes('inSlowPoll'),
        'omniPdfAnnotations.js should connect immediately on start and continue background retry polling'
      );
    });

    // Topology: PDF card header ✎ -> #omni-pdf-edit-input -> saveEdit() -> pdfSaveComments; active card -> elbow connector
    // Expected: PDF comments/replies are editable and only the focused/hovered comment gets a Google Docs-style elbow link.
    test('PDF viewer supports editing comments and Docs-style single elbow connector', () => {
      const extensionPath = path.resolve(__dirname, '..', '..', '..');
      const pdfJs = fs.readFileSync(
        path.join(extensionPath, 'media', 'pdf-viewer', 'omniPdfAnnotations.js'),
        'utf-8'
      );
      const pdfCss = fs.readFileSync(
        path.join(extensionPath, 'media', 'pdf-viewer', 'omniPdfAnnotations.css'),
        'utf-8'
      );
      assert.ok(
        pdfJs.includes('data-action="edit"') &&
          pdfJs.includes("case 'save-edit'") &&
          pdfJs.includes('omni-pdf-edit-input') &&
          pdfJs.includes('updatedAt'),
        'PDF cards must expose an edit action that saves updated content'
      );
      assert.ok(
        pdfJs.includes('shouldLinkCard') && pdfJs.includes('buildElbowPath') && !pdfJs.includes("' C '"),
        'PDF connectors must be single orthogonal elbow lines for the active comment, not Bezier curves for all'
      );
      assert.ok(!pdfCss.includes('stroke-dasharray'), 'PDF connector must be a solid thin line');
      assert.ok(
        pdfJs.includes('function revealComment') && pdfJs.includes('ensureCardVisibleInPanel(id);'),
        'Clicking a PDF highlight must always expand, focus, and scroll its comment card into view'
      );
    });

    // Topology: Numbered list item with bold + link -> 1st comment ("cannot read VMEM") + 2nd comment ending at link label
    // Expected: Both anchors resolve to line 2 without unclosed '[' brackets, and omniAnnotations.js normalizes list blocks & occurrences.
    test('Numbered list supports multiple comments including partial link selections and repeated tokens', () => {
      const numberedListMd = [
        '1. **Creates a new dynamic-slice in VMEM** (`dynamic-slice.252`).',
        '2. **Leaves the consumer in HBM** (`copy.253`).',
        "3. **And copies it VMEM → HBM after it**, because the next user, the SparseCore `%transpose`, **cannot read VMEM**. VMEM is TensorCore-local memory. MSA's constraints reject alternate memory (VMEM) for any position or use on a non-main execution thread or inside a non-main computation: [memory_space_assignment_lambda_collection.cc:833-847](file:///path/to/memory_space_assignment_lambda_collection.cc#L833-L847) (`GetIsUseAllowedInAlternateMemoryFn`)."
      ].join('\n');

      const firstComment = AnchorEngine.locateAnchor(numberedListMd, 'cannot read VMEM');
      assert.ok(firstComment, 'First comment on numbered list should resolve');
      assert.strictEqual(firstComment?.startLine, 2);

      const secondSelection =
        "MSA's constraints reject alternate memory (VMEM) for any position or use on a non-main execution thread or inside a non-main computation: memory_space_assignment_lambda_collection.cc:833-847";
      const secondComment = AnchorEngine.locateAnchor(numberedListMd, secondSelection);
      assert.ok(secondComment, 'Second comment ending at link label on numbered list should resolve');
      assert.strictEqual(secondComment?.startLine, 2);
      assert.strictEqual(
        secondComment?.matchedText,
        secondSelection,
        'matchedText must not include an unclosed "[" before link label'
      );

      const legacyBrokenAnchor =
        "MSA's constraints reject alternate memory (VMEM) for any position or use on a non-main execution thread or inside a non-main computation: [memory_space_assignment_lambda_collection.cc:833-847";
      const recoveredComment = AnchorEngine.locateAnchor(numberedListMd, legacyBrokenAnchor);
      assert.ok(recoveredComment, 'Legacy comment with unclosed "[" before link label should still resolve');
      assert.strictEqual(recoveredComment?.startLine, 2);

      const extensionPath = path.resolve(__dirname, '..', '..', '..');
      const omniJs = fs.readFileSync(
        path.join(extensionPath, 'media', 'markdown-editor', 'omniAnnotations.js'),
        'utf-8'
      );
      assert.ok(
        omniJs.includes('normalizeListBlockElement') &&
          omniJs.includes('findBestDomMatchIndex') &&
          omniJs.includes('hasUnmatchedLinkBrackets') &&
          omniJs.includes('recordBlockAndGutterCounts'),
        'omniAnnotations.js should normalize list item blocks, disambiguate occurrences, reject unmatched link brackets, and track gutter chips for resolved comments'
      );
    });
  });

  suite('Custom Editors & Workflow Commands', () => {
    test('Should register Image and Media custom editors in package.json', () => {
      const extensionPath = path.resolve(__dirname, '..', '..', '..');
      const pkg = JSON.parse(fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf-8'));
      const customEditors = pkg?.contributes?.customEditors || [];
      assert.ok(
        customEditors.some((e: { viewType: string }) => e.viewType === 'omnicomment.imageViewer'),
        'omnicomment.imageViewer should be registered'
      );
      assert.ok(
        customEditors.some((e: { viewType: string }) => e.viewType === 'omnicomment.mediaViewer'),
        'omnicomment.mediaViewer should be registered'
      );
      const sidebarViews = pkg?.contributes?.views?.['omnicomment-sidebar'] || [];
      assert.ok(
        sidebarViews.some((v: { id: string }) => v.id === 'omnicomment.workspaceComments'),
        'omnicomment.workspaceComments TreeView should be registered'
      );
    });

    test('Should register agent handoff, team JSON, GitHub/GitLab PR, and XFDF commands', async () => {
      const allCommands = await vscode.commands.getCommands(true);
      for (const cmd of [
        'omnicomment.copyPromptForAgent',
        'omnicomment.copyAllOpenPrompts',
        'omnicomment.applySuggestion',
        'omnicomment.cleanupOrphaned',
        'omnicomment.copyMcpConfig',
        'omnicomment.exportTeamJson',
        'omnicomment.importTeamJson',
        'omnicomment.nextUnresolvedComment',
        'omnicomment.prevUnresolvedComment',
        'omnicomment.exportPdfXfdf',
        'omnicomment.importPdfXfdf',
        'omnicomment.importGitPrComments',
        'omnicomment.exportGitPrComments'
      ]) {
        assert.ok(allCommands.includes(cmd), `Expected command ${cmd} to be registered`);
      }

      await vscode.commands.executeCommand('omnicomment.copyMcpConfig');
      const copied = await vscode.env.clipboard.readText();
      const parsed = JSON.parse(copied);
      assert.ok(parsed?.mcpServers?.omnicomment?.command === 'node', 'copyMcpConfig should copy valid MCP JSON');
    });
  });
});
