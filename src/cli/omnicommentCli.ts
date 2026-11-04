import * as path from 'path';
import {
  agentDeleteComment,
  agentGetComments,
  agentGetFileVersion,
  agentListCommentedFiles,
  agentPostComment,
  agentReplyComment,
  agentResolveComment,
  exportContextForLLM
} from '../core/AgentAPI';
import { PdfRect } from '../core/types';
import { resolveStorageDirForTarget } from '../storage/WorkspaceDbRegistry';
import { formatTuiCommentCard } from './tuiRenderer';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

interface ParsedCliArgs {
  subcommand: string;
  positional: string[];
  flags: Record<string, string | boolean>;
  rects: PdfRect[];
}

const HELP_TEXT = `OmniComment Agent & Terminal CLI

Usage:
  omnicomment list [--workspace <dir>] [--db <path>]
  omnicomment get <file> [--unresolved] [--include-version] [--format json|llm|tui] [--db <path>]
  omnicomment version <file> [--unresolved] [--db <path>]
  omnicomment post <file> --content <text> [--anchor <text>] [--line <n>] [--page <n>] [--rect <x,y,w,h>] [--author <name>] [--db <path>]
  omnicomment reply <file> --id <commentId> --content <text> [--in-reply-to <itemId>] [--author <name>] [--db <path>]
  omnicomment resolve <file> --id <commentId> [--reopen | --toggle] [--db <path>]
  omnicomment delete <file> --id <commentId> [--reply-id <replyId>] [--db <path>]
  omnicomment db-path [<file-or-workspace>] [--db <path>]
`;

function parseRectString(raw: string): PdfRect | null {
  const parts = raw.split(',').map(s => Number(s.trim()));
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n))) {
    return null;
  }
  return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const subcommand = argv[0] || 'help';
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const rects: PdfRect[] = [];

  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      const key = token.slice(2, eqIdx);
      const val = token.slice(eqIdx + 1);
      if (key === 'rect') {
        const rect = parseRectString(val);
        if (rect) {
          rects.push(rect);
        }
      } else {
        flags[key] = val;
      }
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    const isBooleanFlag =
      key === 'unresolved' ||
      key === 'include-version' ||
      key === 'reopen' ||
      key === 'toggle' ||
      key === 'help';
    if (isBooleanFlag || next === undefined || next.startsWith('--')) {
      flags[key] = true;
      continue;
    }
    i++;
    if (key === 'rect') {
      const rect = parseRectString(next);
      if (rect) {
        rects.push(rect);
      }
    } else {
      flags[key] = next;
    }
  }
  return { subcommand, positional, flags, rects };
}

function getStringFlag(flags: Record<string, string | boolean>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = flags[key];
    if (typeof val === 'string' && val.length > 0) {
      return val;
    }
  }
  return undefined;
}

function getNumberFlag(flags: Record<string, string | boolean>, ...keys: string[]): number | undefined {
  const str = getStringFlag(flags, ...keys);
  if (str === undefined) {
    return undefined;
  }
  const num = Number(str);
  return Number.isFinite(num) ? num : undefined;
}

function handleGetOrVersion(parsed: ParsedCliArgs, io: CliIo, forceVersion: boolean): number {
  const file = parsed.positional[0] || getStringFlag(parsed.flags, 'file', 'uri');
  if (!file) {
    io.stderr('Error: missing <file> argument.');
    return 1;
  }
  const dbPath = getStringFlag(parsed.flags, 'db');
  const includeResolved = !parsed.flags['unresolved'];
  const includeVersion = forceVersion || Boolean(parsed.flags['include-version']);
  const format = getStringFlag(parsed.flags, 'format') || 'json';

  if (includeVersion) {
    const status = agentGetFileVersion(file, { includeResolved, dbPath });
    io.stdout(JSON.stringify(status, null, 2));
    return 0;
  }

  const comments = agentGetComments(file, { includeResolved, dbPath });
  if (format === 'llm') {
    io.stdout(exportContextForLLM(comments));
    return 0;
  }
  if (format === 'tui') {
    const cards = comments.flatMap(c => formatTuiCommentCard(c, true));
    io.stdout(cards.length > 0 ? cards.join('\n') : 'No comments.');
    return 0;
  }
  io.stdout(JSON.stringify(comments, null, 2));
  return 0;
}

function handlePost(parsed: ParsedCliArgs, io: CliIo): number {
  const file = parsed.positional[0] || getStringFlag(parsed.flags, 'file', 'uri');
  const content = getStringFlag(parsed.flags, 'content', 'message', 'text');
  if (!file || !content) {
    io.stderr('Error: post requires <file> and --content <text>.');
    return 1;
  }
  const comment = agentPostComment({
    file,
    content,
    anchorText: getStringFlag(parsed.flags, 'anchor', 'anchor-text'),
    line: getNumberFlag(parsed.flags, 'line'),
    page: getNumberFlag(parsed.flags, 'page'),
    rects: parsed.rects.length > 0 ? parsed.rects : undefined,
    author: getStringFlag(parsed.flags, 'author'),
    dbPath: getStringFlag(parsed.flags, 'db')
  });
  if (!comment) {
    io.stderr('Error: could not locate anchor or create comment.');
    return 1;
  }
  io.stdout(JSON.stringify(comment, null, 2));
  return 0;
}

function handleReply(parsed: ParsedCliArgs, io: CliIo): number {
  const file = parsed.positional[0] || getStringFlag(parsed.flags, 'file', 'uri');
  const commentId = getStringFlag(parsed.flags, 'id', 'comment-id');
  const content = getStringFlag(parsed.flags, 'content', 'message', 'text');
  if (!file || !commentId || !content) {
    io.stderr('Error: reply requires <file>, --id <commentId>, and --content <text>.');
    return 1;
  }
  const reply = agentReplyComment({
    file,
    commentId,
    content,
    inReplyTo: getStringFlag(parsed.flags, 'in-reply-to', 'reply-to'),
    author: getStringFlag(parsed.flags, 'author'),
    dbPath: getStringFlag(parsed.flags, 'db')
  });
  if (!reply) {
    io.stderr(`Error: comment thread "${commentId}" not found.`);
    return 1;
  }
  io.stdout(JSON.stringify(reply, null, 2));
  return 0;
}

function handleResolve(parsed: ParsedCliArgs, io: CliIo): number {
  const file = parsed.positional[0] || getStringFlag(parsed.flags, 'file', 'uri');
  const commentId = getStringFlag(parsed.flags, 'id', 'comment-id');
  if (!file || !commentId) {
    io.stderr('Error: resolve requires <file> and --id <commentId>.');
    return 1;
  }
  const resolved = parsed.flags['toggle']
    ? undefined
    : parsed.flags['reopen']
      ? false
      : true;
  const updated = agentResolveComment({
    file,
    commentId,
    resolved,
    dbPath: getStringFlag(parsed.flags, 'db')
  });
  if (!updated) {
    io.stderr(`Error: comment thread "${commentId}" not found.`);
    return 1;
  }
  io.stdout(JSON.stringify(updated, null, 2));
  return 0;
}

function handleDelete(parsed: ParsedCliArgs, io: CliIo): number {
  const file = parsed.positional[0] || getStringFlag(parsed.flags, 'file', 'uri');
  const commentId = getStringFlag(parsed.flags, 'id', 'comment-id');
  if (!file || !commentId) {
    io.stderr('Error: delete requires <file> and --id <commentId>.');
    return 1;
  }
  const result = agentDeleteComment({
    file,
    commentId,
    replyId: getStringFlag(parsed.flags, 'reply-id'),
    dbPath: getStringFlag(parsed.flags, 'db')
  });
  if (!result.success) {
    io.stderr(`Error: target comment or reply not found in "${file}".`);
    return 1;
  }
  io.stdout(JSON.stringify(result, null, 2));
  return 0;
}

// Invariant: Executes a single CLI command and returns a POSIX exit code (0 = success, 1 = error).
// Why: Separating pure CLI dispatch from process.exit allows full unit testing in Mocha.
// Example: runOmniCommentCli(['get', '/w/doc.md'], io) => 0.
export function runOmniCommentCli(
  argv: readonly string[],
  io: CliIo = {
    stdout: msg => process.stdout.write(msg + '\n'),
    stderr: msg => process.stderr.write(msg + '\n')
  }
): number {
  const parsed = parseCliArgs(argv);
  if (parsed.flags['help'] || parsed.subcommand === 'help' || parsed.subcommand === '--help') {
    io.stdout(HELP_TEXT.trim());
    return 0;
  }
  const dbPath = getStringFlag(parsed.flags, 'db');
  switch (parsed.subcommand) {
    case 'list': {
      const target = parsed.positional[0] || getStringFlag(parsed.flags, 'workspace');
      const files = agentListCommentedFiles(target, { dbPath });
      io.stdout(JSON.stringify(files, null, 2));
      return 0;
    }
    case 'get':
    case 'read':
      return handleGetOrVersion(parsed, io, false);
    case 'version':
      return handleGetOrVersion(parsed, io, true);
    case 'post':
    case 'add':
      return handlePost(parsed, io);
    case 'reply':
      return handleReply(parsed, io);
    case 'resolve':
      return handleResolve(parsed, io);
    case 'delete':
    case 'rm':
      return handleDelete(parsed, io);
    case 'db-path': {
      const target = parsed.positional[0] || getStringFlag(parsed.flags, 'workspace') || process.cwd();
      const storageDir = resolveStorageDirForTarget(target, { dbPath });
      io.stdout(
        JSON.stringify(
          {
            storageDir,
            dbPath: path.join(storageDir, 'omnicomment.db')
          },
          null,
          2
        )
      );
      return 0;
    }
    default:
      io.stderr(`Unknown subcommand "${parsed.subcommand}". Run "omnicomment --help" for usage.`);
      return 1;
  }
}

if (require.main === module) {
  const code = runOmniCommentCli(process.argv.slice(2));
  process.exitCode = code;
}
