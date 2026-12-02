import * as path from 'path';
import * as vscode from 'vscode';
import { parseLinkerMap } from './parser';
import { getMapWebviewContent } from './webview';

const MAP_KEYWORD_DOCS: Record<string, string> = {
  '*fill*': 'Padding bytes inserted by the linker to satisfy alignment requirements.',
  COMMON: 'Uninitialized global symbols merged into `.bss` (tentative definitions).',
  LOAD: 'Object file or archive loaded by the linker.',
  'START GROUP': 'Beginning of a `--start-group` archive search cycle.',
  'END GROUP': 'End of an `--end-group` archive search cycle.',
  PROVIDE: 'Symbol defined by the linker script only if referenced and not defined by an object file.',
  PROVIDE_HIDDEN: 'Hidden symbol defined by the linker script if referenced and undefined.',
  ASSERT: 'Linker script assertion evaluated at link time.',
  FILL: 'Fill pattern applied to gaps within an output section.',
  NOLOAD: 'Section not loaded into Flash/file image (e.g. `.bss`, `.noinit`).',
};

const MAJOR_HEADERS = new Set([
  'Archive member included to satisfy reference by file (symbol)',
  'As-needed library included to satisfy reference by file (symbol)',
  'Allocating common symbols',
  'Discarded input sections',
  'Memory Configuration',
  'Linker script and memory map',
  'Cross Reference Table',
]);

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const parts = [`${bytes.toLocaleString()} bytes`];
  if (bytes >= 1073741824) parts.push(`${(bytes / 1073741824).toFixed(2)} GiB`);
  else if (bytes >= 1048576) parts.push(`${(bytes / 1048576).toFixed(2)} MiB`);
  else if (bytes >= 1024) parts.push(`${(bytes / 1024).toFixed(1)} KiB`);
  return parts.join(' — ');
}

class LdMapSymbolProvider implements vscode.DocumentSymbolProvider {
  public provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
    const symbols: vscode.DocumentSymbol[] = [];
    let currentHeader: vscode.DocumentSymbol | null = null;
    let inMemoryMap = false;

    for (let i = 0; i < document.lineCount; i++) {
      const lineText = document.lineAt(i).text;
      const trimmed = lineText.trim();
      if (!trimmed) continue;

      if (MAJOR_HEADERS.has(trimmed)) {
        if (currentHeader) {
          currentHeader.range = new vscode.Range(currentHeader.range.start, document.lineAt(i - 1).range.end);
        }
        const range = document.lineAt(i).range;
        currentHeader = new vscode.DocumentSymbol(trimmed, 'section', vscode.SymbolKind.Namespace, range, range);
        symbols.push(currentHeader);
        inMemoryMap = trimmed === 'Linker script and memory map';
        continue;
      }

      if (inMemoryMap && currentHeader &&
          /^([A-Za-z_.$][A-Za-z0-9_.*$-]*|\/DISCARD\/)(?:\s|$)/.test(lineText) &&
          !/^(LOAD|START GROUP|END GROUP|OUTPUT|AS_NEEDED|INPUT|GROUP)\b/.test(lineText)) {
        const m = /^([A-Za-z_.$][A-Za-z0-9_.*$-]*|\/DISCARD\/)\s*(0x[0-9a-fA-F]+)?\s*(0x[0-9a-fA-F]+)?/.exec(lineText);
        if (m) {
          const range = document.lineAt(i).range;
          const detail = [m[2], m[3]].filter(Boolean).join(' ');
          currentHeader.children.push(
            new vscode.DocumentSymbol(m[1], detail || 'output section', vscode.SymbolKind.Struct, range, range)
          );
        }
      }
    }

    if (currentHeader && document.lineCount > 0) {
      currentHeader.range = new vscode.Range(
        currentHeader.range.start,
        document.lineAt(document.lineCount - 1).range.end
      );
    }

    return symbols;
  }
}

class LdMapHoverProvider implements vscode.HoverProvider {
  public provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    const wordRange = document.getWordRangeAtPosition(position, /\*fill\*|0x[0-9a-fA-F]+|[A-Za-z_]+(?:\s+GROUP)?/);
    if (!wordRange) return undefined;
    const word = document.getText(wordRange);

    if (MAP_KEYWORD_DOCS[word]) {
      return new vscode.Hover(new vscode.MarkdownString(`**${word}** — ${MAP_KEYWORD_DOCS[word]}`), wordRange);
    }

    if (/^0x[0-9a-fA-F]+$/.test(word)) {
      const val = parseInt(word, 16);
      if (Number.isFinite(val)) {
        return new vscode.Hover(
          new vscode.MarkdownString(`**${word}** = \`${val.toLocaleString()}\` (${formatByteSize(val)})`),
          wordRange
        );
      }
    }

    return undefined;
  }
}

class MapViewProvider implements vscode.CustomReadonlyEditorProvider {
  public static readonly viewType = 'ldmap.mapView';

  constructor(private context: vscode.ExtensionContext) {}

  private async loadLdRegions(): Promise<Record<string, { origin: number; length: number }> | undefined> {
    const lp = this.context.workspaceState.get<string>('ldmap.ldScript');
    if (!lp) return undefined;
    try {
      const raw = await vscode.workspace.fs.readFile(vscode.Uri.file(lp));
      const text = Buffer.from(raw).toString('utf8');
      const evalSize = (raw: string): number | undefined => {
        const m = /^\s*(0x[0-9a-fA-F]+|0b[01]+|\d+(?:\.\d+)?)\s*([KkMmGg])?\s*$/.exec(raw);
        if (!m) return undefined;
        const base = m[1].toLowerCase().startsWith('0x') ? parseInt(m[1], 16) : m[1].toLowerCase().startsWith('0b') ? parseInt(m[1].slice(2), 2) : parseFloat(m[1]);
        const mult = m[2] ? ({ k: 1024, m: 1048576, g: 1073741824 }[m[2].toLowerCase()] ?? 1) : 1;
        return Number.isFinite(base) ? base * mult : undefined;
      };
      const regions: Record<string, { origin: number; length: number }> = {};
      for (const line of text.split(/\r?\n/)) {
        const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\([^)]*\))?\s*:\s*ORIGIN\s*=\s*([^,]+),\s*LENGTH\s*=\s*([^\s}]+)/i.exec(line);
        if (m) {
          const origin = evalSize(m[2]);
          const length = evalSize(m[3]);
          if (origin !== undefined && length !== undefined) regions[m[1]] = { origin, length };
        }
      }
      return Object.keys(regions).length ? regions : undefined;
    } catch {
      return undefined;
    }
  }

  public openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken
  ): vscode.CustomDocument {
    return { uri, dispose: () => {} };
  }

  public async resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    webviewPanel.webview.options = { enableScripts: true };
    const fsPath = document.uri.fsPath;
    const baseName = path.basename(fsPath) || fsPath;
    webviewPanel.title = `${baseName} (map)`;

    let initialized = false;
    const load = async () => {
      try {
        const raw = await vscode.workspace.fs.readFile(document.uri);
        const text = Buffer.from(raw).toString('utf8');
        const parsed = parseLinkerMap(text);
        const ldRegions = await this.loadLdRegions();
        if (!initialized) {
          initialized = true;
          webviewPanel.webview.html = getMapWebviewContent({ ...parsed, ldRegions }, baseName);
        } else {
          void webviewPanel.webview.postMessage({
            type: 'update',
            payload: { fileName: baseName, ...parsed, ldRegions },
          });
        }
      } catch (err) {
        initialized = false;
        webviewPanel.webview.html = `<!DOCTYPE html><body style="font-family:sans-serif;padding:16px;color:#f48771">
          Failed to parse map file: ${String(err)}</body>`;
      }
    };

    await load();

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'openRaw') {
        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
      } else if (msg.type === 'copy' && typeof msg.text === 'string') {
        await vscode.env.clipboard.writeText(msg.text);
      } else if (msg.type === 'exportFile' && typeof msg.content === 'string') {
        const ext = msg.ext === 'json' ? 'json' : 'csv';
        const target = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(fsPath + '.' + ext),
          filters: { [ext.toUpperCase()]: [ext] },
        });
        if (target) {
          await vscode.workspace.fs.writeFile(target, Buffer.from(msg.content, 'utf8'));
          void vscode.window.showInformationMessage(`Exported ${target.fsPath}`);
        }
      } else if (msg.type === 'pickBaseline') {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          filters: { 'Linker Map': ['map'] },
        });
        if (picked && picked[0]) {
          try {
            const bRaw = await vscode.workspace.fs.readFile(picked[0]);
            const bParsed = parseLinkerMap(Buffer.from(bRaw).toString('utf8'));
            void webviewPanel.webview.postMessage({
              type: 'baseline',
              payload: { fileName: path.basename(picked[0].fsPath), ...bParsed },
            });
          } catch (err) {
            void vscode.window.showErrorMessage(`Failed to parse baseline: ${String(err)}`);
          }
        }
      }
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleLoad = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { void load(); }, 250);
    };
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(fsPath)), baseName)
    );
    watcher.onDidChange(scheduleLoad);
    watcher.onDidCreate(scheduleLoad);

    webviewPanel.onDidDispose(() => {
      if (timer) clearTimeout(timer);
      watcher.dispose();
      msgSub.dispose();
    });
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const selector: vscode.DocumentSelector = { language: 'ldmap' };
  context.subscriptions.push(
    vscode.languages.registerDocumentSymbolProvider(selector, new LdMapSymbolProvider()),
    vscode.languages.registerHoverProvider(selector, new LdMapHoverProvider()),
    vscode.window.registerCustomEditorProvider(MapViewProvider.viewType, new MapViewProvider(context), {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('ldmap.openAnalyzer', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (target) {
        await vscode.commands.executeCommand('vscode.openWith', target, MapViewProvider.viewType);
      }
    }),
    vscode.commands.registerCommand('ldmap.setLdScript', async () => {
      const uris = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'Linker scripts': ['ld', 'lds', 'ldscript', 'sct', 'icf', 'ld.S', 'ld.s'] } });
      if (uris && uris[0]) {
        await context.workspaceState.update('ldmap.ldScript', uris[0].fsPath);
        vscode.window.showInformationMessage('MemMap linker script set: ' + uris[0].fsPath);
      }
    }),
    vscode.commands.registerCommand('ldmap.clearLdScript', async () => {
      await context.workspaceState.update('ldmap.ldScript', undefined);
      vscode.window.showInformationMessage('MemMap linker script cleared.');
    })
  );
}

export function deactivate(): void {}
