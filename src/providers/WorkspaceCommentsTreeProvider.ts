import * as path from 'path';
import * as vscode from 'vscode';
import { Comment } from '../core/types';
import { ICommentStore } from '../storage/CommentStore';

export class WorkspaceFileNode extends vscode.TreeItem {
  constructor(
    public readonly uri: vscode.Uri,
    public readonly comments: Comment[]
  ) {
    const openCount = comments.filter(c => !c.resolved).length;
    super(path.basename(uri.fsPath || uri.toString()), vscode.TreeItemCollapsibleState.Expanded);
    this.description = `${openCount} open / ${comments.length}`;
    this.tooltip = uri.fsPath || uri.toString();
    this.iconPath = vscode.ThemeIcon.File;
    this.contextValue = 'omniWorkspaceFile';
  }
}

export class WorkspaceCommentNode extends vscode.TreeItem {
  constructor(
    public readonly uri: vscode.Uri,
    public readonly comment: Comment
  ) {
    const label = (comment.content || comment.anchor.text || '[Annotation]').replace(/\s+/g, ' ').slice(0, 60);
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = `${comment.author} · L${(comment.anchor?.startLine ?? 0) + 1}`;
    this.tooltip = comment.content || comment.anchor.text;
    this.iconPath = new vscode.ThemeIcon(comment.resolved ? 'check' : 'comment');
    this.command = {
      command: 'omnicomment.openWorkspaceTreeComment',
      title: 'Jump to Comment',
      arguments: [uri, comment.id]
    };
  }
}

type TreeNode = WorkspaceFileNode | WorkspaceCommentNode;

/**
 * Multi-file VS Code TreeView grouping all OmniComment threads across the workspace.
 */
export class WorkspaceCommentsTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<TreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly store: ICommentStore) {}

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: TreeNode): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: TreeNode): TreeNode[] {
    if (!element) {
      return this.store
        .listRecords()
        .filter(r => r.comments.length > 0)
        .map(r => new WorkspaceFileNode(vscode.Uri.parse(r.fileKey), r.comments));
    }
    if (element instanceof WorkspaceFileNode) {
      return element.comments.map(c => new WorkspaceCommentNode(element.uri, c));
    }
    return [];
  }
}
