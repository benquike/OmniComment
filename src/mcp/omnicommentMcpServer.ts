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

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

const MCP_TOOLS = [
  {
    name: 'omnicomment_list_files',
    description:
      'List all files in the workspace that have OmniComment threads stored in SQLite, including open/resolved counts and file version drift status.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: {
          type: 'string',
          description: 'Optional workspace directory or target file path used to locate omnicomment.db'
        },
        dbPath: {
          type: 'string',
          description: 'Optional explicit path to omnicomment.db or its storage directory'
        }
      }
    }
  },
  {
    name: 'omnicomment_get_comments',
    description:
      'Read OmniComment threads for a text, Markdown, or PDF file. Automatically reconciles line numbers if a text file drifted on disk.',
    inputSchema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', description: 'Absolute path or file:// URI of the target file' },
        includeResolved: {
          type: 'boolean',
          description: 'Whether to include resolved comment threads (default: true)'
        },
        includeVersion: {
          type: 'boolean',
          description: 'Whether to include storedVersion, currentVersion, and drift status'
        },
        format: {
          type: 'string',
          enum: ['json', 'llm'],
          description: 'Output format: structured JSON (default) or compact LLM markdown block'
        },
        dbPath: { type: 'string', description: 'Optional explicit path to omnicomment.db' }
      }
    }
  },
  {
    name: 'omnicomment_get_file_version',
    description:
      'Get the stored and current file version fingerprints (SHA-256, size, mtime, git commit, git blob) and staleness status for a commented file.',
    inputSchema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', description: 'Absolute path or file:// URI of the target file' },
        includeResolved: { type: 'boolean', description: 'Include resolved threads (default: true)' },
        dbPath: { type: 'string', description: 'Optional explicit path to omnicomment.db' }
      }
    }
  },
  {
    name: 'omnicomment_post_comment',
    description:
      'Post a new comment on a text/Markdown file (anchored by anchorText or 1-based line) or on a PDF file (anchored by page and optional normalized rects).',
    inputSchema: {
      type: 'object',
      required: ['file', 'content'],
      properties: {
        file: { type: 'string', description: 'Absolute path or file:// URI of the target file' },
        content: { type: 'string', description: 'Markdown body of the comment' },
        anchorText: {
          type: 'string',
          description: 'Exact or fuzzy text snippet in the document to anchor the comment to'
        },
        line: {
          type: 'number',
          description: '1-based line number for text files when anchorText is not provided'
        },
        page: { type: 'number', description: '1-based page number for PDF comments' },
        rects: {
          type: 'array',
          description: 'Optional normalized bounding boxes [{x, y, w, h}] in 0..1 page coordinates for PDFs',
          items: {
            type: 'object',
            required: ['x', 'y', 'w', 'h'],
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              w: { type: 'number' },
              h: { type: 'number' }
            }
          }
        },
        author: { type: 'string', description: 'Author name (defaults to agent or git user)' },
        dbPath: { type: 'string', description: 'Optional explicit path to omnicomment.db' }
      }
    }
  },
  {
    name: 'omnicomment_reply_comment',
    description:
      'Add a reply to an existing OmniComment thread, optionally replying to a specific comment or reply ID in the middle of the thread.',
    inputSchema: {
      type: 'object',
      required: ['file', 'commentId', 'content'],
      properties: {
        file: { type: 'string', description: 'Absolute path or file:// URI of the target file' },
        commentId: { type: 'string', description: 'ID of the root comment thread' },
        content: { type: 'string', description: 'Markdown body of the reply' },
        inReplyTo: {
          type: 'string',
          description: 'Optional ID of the specific comment or reply being responded to'
        },
        author: { type: 'string', description: 'Author name (defaults to agent)' },
        dbPath: { type: 'string', description: 'Optional explicit path to omnicomment.db' }
      }
    }
  },
  {
    name: 'omnicomment_resolve_comment',
    description: 'Resolve, reopen, or toggle the resolution status of an OmniComment thread.',
    inputSchema: {
      type: 'object',
      required: ['file', 'commentId'],
      properties: {
        file: { type: 'string', description: 'Absolute path or file:// URI of the target file' },
        commentId: { type: 'string', description: 'ID of the comment thread' },
        resolved: {
          type: 'boolean',
          description: 'Set true to resolve, false to reopen, or omit to toggle'
        },
        dbPath: { type: 'string', description: 'Optional explicit path to omnicomment.db' }
      }
    }
  },
  {
    name: 'omnicomment_delete_comment',
    description:
      'Delete an entire OmniComment thread or a single reply within a thread (when replyId is provided).',
    inputSchema: {
      type: 'object',
      required: ['file', 'commentId'],
      properties: {
        file: { type: 'string', description: 'Absolute path or file:// URI of the target file' },
        commentId: { type: 'string', description: 'ID of the comment thread' },
        replyId: {
          type: 'string',
          description: 'Optional ID of a single reply to delete instead of the whole thread'
        },
        dbPath: { type: 'string', description: 'Optional explicit path to omnicomment.db' }
      }
    }
  }
];

function buildToolSuccess(payload: unknown) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: 'text', text }],
    isError: false
  };
}

function buildToolError(message: string) {
  return {
    content: [{ type: 'text', text: message }],
    isError: true
  };
}

function executeMcpToolCall(name: string, args: Record<string, unknown>) {
  const dbPath = typeof args.dbPath === 'string' ? args.dbPath : undefined;
  switch (name) {
    case 'omnicomment_list_files': {
      const workspace = typeof args.workspace === 'string' ? args.workspace : undefined;
      return buildToolSuccess(agentListCommentedFiles(workspace, { dbPath }));
    }
    case 'omnicomment_get_comments': {
      const file = typeof args.file === 'string' ? args.file : '';
      if (!file) {
        return buildToolError('Missing required parameter "file".');
      }
      const includeResolved = args.includeResolved !== false;
      if (args.includeVersion === true) {
        return buildToolSuccess(agentGetFileVersion(file, { includeResolved, dbPath }));
      }
      const comments = agentGetComments(file, { includeResolved, dbPath });
      if (args.format === 'llm') {
        return buildToolSuccess(exportContextForLLM(comments));
      }
      return buildToolSuccess(comments);
    }
    case 'omnicomment_get_file_version': {
      const file = typeof args.file === 'string' ? args.file : '';
      if (!file) {
        return buildToolError('Missing required parameter "file".');
      }
      const includeResolved = args.includeResolved !== false;
      return buildToolSuccess(agentGetFileVersion(file, { includeResolved, dbPath }));
    }
    case 'omnicomment_post_comment': {
      const file = typeof args.file === 'string' ? args.file : '';
      const content = typeof args.content === 'string' ? args.content : '';
      const comment = agentPostComment({
        file,
        content,
        anchorText: typeof args.anchorText === 'string' ? args.anchorText : undefined,
        line: typeof args.line === 'number' ? args.line : undefined,
        page: typeof args.page === 'number' ? args.page : undefined,
        rects: Array.isArray(args.rects) ? (args.rects as PdfRect[]) : undefined,
        author: typeof args.author === 'string' ? args.author : undefined,
        dbPath
      });
      if (!comment) {
        return buildToolError('Failed to locate anchor or create comment.');
      }
      return buildToolSuccess(comment);
    }
    case 'omnicomment_reply_comment': {
      const reply = agentReplyComment({
        file: typeof args.file === 'string' ? args.file : '',
        commentId: typeof args.commentId === 'string' ? args.commentId : '',
        content: typeof args.content === 'string' ? args.content : '',
        inReplyTo: typeof args.inReplyTo === 'string' ? args.inReplyTo : undefined,
        author: typeof args.author === 'string' ? args.author : undefined,
        dbPath
      });
      if (!reply) {
        return buildToolError('Comment thread not found or invalid reply parameters.');
      }
      return buildToolSuccess(reply);
    }
    case 'omnicomment_resolve_comment': {
      const updated = agentResolveComment({
        file: typeof args.file === 'string' ? args.file : '',
        commentId: typeof args.commentId === 'string' ? args.commentId : '',
        resolved: typeof args.resolved === 'boolean' ? args.resolved : undefined,
        dbPath
      });
      if (!updated) {
        return buildToolError('Comment thread not found.');
      }
      return buildToolSuccess(updated);
    }
    case 'omnicomment_delete_comment': {
      const res = agentDeleteComment({
        file: typeof args.file === 'string' ? args.file : '',
        commentId: typeof args.commentId === 'string' ? args.commentId : '',
        replyId: typeof args.replyId === 'string' ? args.replyId : undefined,
        dbPath
      });
      if (!res.success) {
        return buildToolError('Target comment thread or reply not found.');
      }
      return buildToolSuccess(res);
    }
    default:
      return buildToolError(`Unknown tool "${name}".`);
  }
}

// Invariant: Handles a single MCP JSON-RPC 2.0 request and returns a JSON-RPC response (or null for notifications).
// Why: Pure request-response dispatch enables deterministic unit testing alongside stdio framing.
// Example: handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) => { result: { tools } }.
export function handleMcpJsonRpcRequest(req: JsonRpcRequest): JsonRpcResponse | null {
  if (!req.method || req.id === undefined) {
    return null;
  }
  switch (req.method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion:
            (req.params?.protocolVersion as string | undefined) || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: {
            name: 'omnicomment-mcp',
            version: '0.3.3'
          }
        }
      };
    case 'ping':
      return { jsonrpc: '2.0', id: req.id, result: {} };
    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: { tools: MCP_TOOLS }
      };
    case 'tools/call': {
      const toolName = typeof req.params?.name === 'string' ? req.params.name : '';
      const toolArgs =
        req.params?.arguments && typeof req.params.arguments === 'object'
          ? (req.params.arguments as Record<string, unknown>)
          : {};
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: executeMcpToolCall(toolName, toolArgs)
      };
    }
    default:
      return {
        jsonrpc: '2.0',
        id: req.id,
        error: {
          code: -32601,
          message: `Method not found: ${req.method}`
        }
      };
  }
}

export function startMcpStdioServer(): void {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    while (true) {
      const newlineIdx = buffer.indexOf('\n');
      if (newlineIdx === -1) {
        break;
      }
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (!line || line.startsWith('Content-Length:')) {
        continue;
      }
      try {
        const req = JSON.parse(line) as JsonRpcRequest;
        const resp = handleMcpJsonRpcRequest(req);
        if (resp) {
          process.stdout.write(JSON.stringify(resp) + '\n');
        }
      } catch {
        // Ignore malformed lines
      }
    }
  });
}

if (require.main === module) {
  startMcpStdioServer();
}
