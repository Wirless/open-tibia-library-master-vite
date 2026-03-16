import { useState, useRef, useCallback } from 'react';
import JSZip from 'jszip';

// ── Library modules (unchanged) ──────────────────────────────
import { Client } from '../modules/client';
import { DatManager } from '../modules/datFile/datManager';
import { OtbManager } from '../modules/otbFile/otbManager';
import { SpriteManager } from '../modules/sprFile/spriteManager';
import { ImageGenerator } from '../modules/imageGenerator/imageGenerator';
import { InputFile } from '../modules/fileHandlers/inputFile';
import { DatThingCategory, GameFeature } from '../modules/constants/const';

// ── Types ─────────────────────────────────────────────────────
type Phase = 'idle' | 'loading' | 'ready' | 'generating' | 'done' | 'error';

interface LogEntry { id: number; msg: string; type: 'info' | 'success' | 'error' | 'default'; }

interface Options {
  onlyPickable: boolean;
  forceExtendedSprites: boolean;
  enableTransparency: boolean;
  enableEnhancedAnimations: boolean;
  enableIdleAnimations: boolean;
  useDatItemIds: boolean;
}

// ── Helpers ───────────────────────────────────────────────────
function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((res, rej) => {
    const reader = new FileReader();
    reader.onload = e => res(e.target!.result as ArrayBuffer);
    reader.onerror = () => rej(new Error('Failed to read file'));
    reader.readAsArrayBuffer(file);
  });
}

function downloadBlob(filename: string, blob: Blob) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ── Main Component ────────────────────────────────────────────
export default function App() {
  const [clientVersion, setClientVersion] = useState(860);
  const [sprFile, setSprFile]   = useState<File | null>(null);
  const [datFile, setDatFile]   = useState<File | null>(null);
  const [otbFile, setOtbFile]   = useState<File | null>(null);
  const [options, setOptions]   = useState<Options>({
    onlyPickable: true,
    forceExtendedSprites: false,
    enableTransparency: false,
    enableEnhancedAnimations: false,
    enableIdleAnimations: false,
    useDatItemIds: false,
  });
  const [phase, setPhase]       = useState<Phase>('idle');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [statusMsg, setStatusMsg] = useState('Not running');
  const [logs, setLogs]         = useState<LogEntry[]>([]);
  const logId = useRef(0);

  // Library state refs (mutable, not reactive)
  const sprMgrRef  = useRef<SpriteManager | null>(null);
  const datMgrRef  = useRef<DatManager | null>(null);
  const otbMgrRef  = useRef<OtbManager | null>(null);
  const clientRef  = useRef<Client | null>(null);

  // ── Logging ────────────────────────────────────────────────
  const log = useCallback((msg: string, type: LogEntry['type'] = 'default') => {
    setLogs(prev => [...prev.slice(-99), { id: logId.current++, msg, type }]);
  }, []);

  // ── Status helper ──────────────────────────────────────────
  const status = useCallback((msg: string) => {
    setStatusMsg(msg);
    log(msg, msg.startsWith('ERROR') ? 'error' : msg.startsWith('✓') ? 'success' : 'info');
    console.log('[OpenTibia]', msg);
  }, [log]);

  // ── Load Files ─────────────────────────────────────────────
  const handleLoad = useCallback(async () => {
    if (!sprFile || !datFile) {
      status('ERROR: Please select at least SPR and DAT files.');
      return;
    }
    const otbRequired = !options.useDatItemIds;
    if (otbRequired && !otbFile) {
      status('ERROR: OTB file required (or enable "Use .dat item IDs").');
      return;
    }

    setPhase('loading');
    sprMgrRef.current = null;
    datMgrRef.current = null;
    otbMgrRef.current = null;

    try {
      // 1. Client
      status(`Loading client version ${clientVersion}...`);
      const client = new Client();
      client.setClientVersion(clientVersion);
      if (options.forceExtendedSprites)    client.enableFeature(GameFeature.GameSpritesU32);
      if (options.enableTransparency)      client.enableFeature(GameFeature.GameSpritesAlphaChannel);
      if (options.enableEnhancedAnimations) client.enableFeature(GameFeature.GameEnhancedAnimations);
      if (options.enableIdleAnimations)    client.enableFeature(GameFeature.GameIdleAnimations);
      clientRef.current = client;

      // 2. SPR
      status('Loading SPR file...');
      const sprBuf = await readFileAsArrayBuffer(sprFile);
      const extendedActive = client.getFeature(GameFeature.GameSpritesU32);
      log(`SPR file size: ${(sprBuf.byteLength / 1024 / 1024).toFixed(2)} MB | SpritesU32: ${extendedActive}`, 'info');
      const sprMgr = new SpriteManager(client);
      let sprError: unknown;
      let sprOk = false;
      try {
        sprOk = sprMgr.loadSpr(new InputFile(new DataView(sprBuf)));
      } catch (e) { sprError = e; }
      if (!sprOk) {
        const detail = sprError instanceof Error ? sprError.message : String(sprError ?? '');
        throw new Error(`Failed to parse SPR file.${detail ? ' Reason: ' + detail : ''} — Try toggling "Extended sprites" (needed for v960+).`);
      }
      sprMgrRef.current = sprMgr;
      status(`✓ SPR loaded — ${sprMgr.getSpritesCount()} sprites`);

      // 3. DAT
      status('Loading DAT file...');
      const datBuf = await readFileAsArrayBuffer(datFile);
      const datMgr = new DatManager(client);
      if (!datMgr.loadDat(new InputFile(new DataView(datBuf)))) {
        throw new Error('Failed to parse DAT file. Check client version.');
      }
      datMgrRef.current = datMgr;
      status('✓ DAT loaded');

      // 4. OTB
      const otbMgr = new OtbManager(client);
      if (otbRequired && otbFile) {
        status('Loading OTB file...');
        const otbBuf = await readFileAsArrayBuffer(otbFile);
        if (!otbMgr.loadOtb(new InputFile(new DataView(otbBuf)))) {
          throw new Error('Failed to parse OTB file.');
        }
        status('✓ OTB loaded');
      }
      otbMgrRef.current = otbMgr;

      setPhase('ready');
      status('✓ All files loaded — ready to generate images!');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setPhase('error');
      status(`ERROR: ${msg}`);
    }
  }, [clientVersion, datFile, options, otbFile, sprFile, status]);

  // ── Generate Images ────────────────────────────────────────
  const handleGenerate = useCallback(() => {
    const spr = sprMgrRef.current;
    const dat = datMgrRef.current;
    const otb = otbMgrRef.current;

    if (!spr || !dat || !otb) {
      status('ERROR: Load files first.');
      return;
    }

    setPhase('generating');
    setProgress({ done: 0, total: 0 });
    status('Starting image generation...');

    const imageGenerator = new ImageGenerator(dat, spr, otb);
    const zip = new JSZip();

    const total = options.useDatItemIds
      ? dat.getCategory(DatThingCategory.ThingCategoryItem).length
      : otb.getLastId();

    setProgress({ done: 0, total });

    function processItem(serverId: number) {
      if (!dat || !otb) return;
      const limit = options.useDatItemIds
        ? dat.getCategory(DatThingCategory.ThingCategoryItem).length
        : otb.getLastId();

      setProgress({ done: serverId, total: limit });

      if (serverId > limit) {
        // Pack zip
        status('Packing images into ZIP… (may take a moment)');
        zip.generateAsync({ type: 'blob' }).then((blob) => {
          console.log('ZIP size:', blob.size);
          setPhase('done');
          setProgress({ done: limit, total: limit });
          status(`✓ Done! Downloaded items.zip (${(blob.size / 1024 / 1024).toFixed(1)} MB)`);
          downloadBlob('items.zip', blob);
        });
        return;
      }

      // Skip invalid OTB ids
      if (!options.useDatItemIds && !otb!.isValidOtbId(serverId)) {
        setTimeout(() => processItem(serverId + 1), 0);
        return;
      }

      let clientItemId = serverId;
      if (!options.useDatItemIds) {
        clientItemId = otb!.getItem(serverId)?.getClientId() ?? 0;
        if (!clientItemId) { setTimeout(() => processItem(serverId + 1), 0); return; }
      }

      const itemThingType = dat!.getItem(clientItemId);
      if (!itemThingType) { setTimeout(() => processItem(serverId + 1), 0); return; }
      if (options.onlyPickable && !itemThingType.isPickupable()) { setTimeout(() => processItem(serverId + 1), 0); return; }

      const itemSprites = options.useDatItemIds
        ? imageGenerator.generateItemImagesByClientId(serverId)
        : imageGenerator.generateItemImagesByServerId(serverId);

      if (!itemSprites || itemSprites.length === 0) {
        setTimeout(() => processItem(serverId + 1), 0);
        return;
      }

      const first = itemSprites[0];
      const canvas = document.createElement('canvas');
      canvas.width  = first.getWidth() * itemSprites.length;
      canvas.height = first.getHeight();
      const ctx = canvas.getContext('2d')!;

      for (let f = 0; f < itemSprites.length; f++) {
        const palette = ctx.getImageData(first.getWidth() * f, 0, first.getWidth(), first.getHeight());
        const sp      = itemSprites[f];
        palette.data.set(new Uint8ClampedArray(sp.getPixels().m_buffer.buffer));
        ctx.putImageData(palette, first.getWidth() * f, 0);
      }

      canvas.toBlob((blob) => {
        if (blob) zip.file(`items/${serverId}_${itemSprites.length}.png`, blob);
        canvas.remove();
        setTimeout(() => processItem(serverId + 1), 0);
      });
    }

    // Start from item ID 1
    setTimeout(() => processItem(1), 10);
  }, [options, status]);

  // ── Toggle option ──────────────────────────────────────────
  const toggleOption = (key: keyof Options) =>
    setOptions(prev => ({ ...prev, [key]: !prev[key] }));

  // ── Derived state ──────────────────────────────────────────
  const otbRequired    = !options.useDatItemIds;
  const canLoad        = !!sprFile && !!datFile && (!otbRequired || !!otbFile);
  const canGenerate    = phase === 'ready' || phase === 'done';
  const isLoading      = phase === 'loading';
  const isGenerating   = phase === 'generating';
  const progressPct    = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  const phaseStateClass = phase === 'generating' ? 'running'
    : phase === 'loading' ? 'loading'
    : phase === 'done'    ? 'done'
    : phase === 'error'   ? 'error'
    : phase === 'ready'   ? 'done'
    : 'idle';

  const phaseLabel = phase === 'idle' ? 'Not running'
    : phase === 'loading'    ? 'Loading files…'
    : phase === 'ready'      ? 'Ready'
    : phase === 'generating' ? `Generating… ${progress.done}/${progress.total}`
    : phase === 'done'       ? 'Complete'
    : 'Error';

  return (
    <div className="app-wrapper">
      {/* ── Header ── */}
      <header className="app-header">
        <div className="header-badge">
          <span className="dot" />
          OpenTibia Library
        </div>
        <h1 className="app-title">Item Image Frames<br/>Generator</h1>
        <p className="app-subtitle">
          Convert Tibia client files into animated item image frames.
          Supports client versions 740–1099+.
        </p>
        <div className="privacy-badge">
          🔒 Everything runs locally — no files are uploaded to any server
        </div>
      </header>

      {/* ── How To Card ── */}
      <div className="how-to-card">
        <div className="how-to-title">📋 How to use</div>
        <div className="steps-grid">
          {[
            'Enter your Tibia client version (e.g. 860)',
            'Select your .spr, .dat, and .otb files',
            'Click LOAD FILES and watch the progress',
            'Click GENERATE IMAGES — a ZIP will download',
            <>Convert PNGs to animations at <a href="https://item-images.ots.me/png-to-gif-converter/" target="_blank" rel="noreferrer">item-images.ots.me</a></>,
          ].map((text, i) => (
            <div className="step-item" key={i}>
              <div className="step-num">{i + 1}</div>
              <div className="step-text">{text}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Main Card ── */}
      <div className="main-card">

        {/* ── Section: Version ── */}
        <div className="card-section">
          <div className="section-title">Client Version</div>
          <div className="version-row">
            <span className="version-label">Version:</span>
            <div className="version-input-wrap">
              <input
                id="clientversion"
                type="number"
                className="version-input"
                value={clientVersion}
                min={740}
                max={1200}
                onChange={e => setClientVersion(parseInt(e.target.value) || 860)}
              />
            </div>
            <span className="version-hint">
              Format: <b>860</b> not 8.60 &nbsp;·&nbsp;
              Range: 740–1099 &nbsp;·&nbsp;
              Use <b>1099</b> for latest (12+)
            </span>
          </div>
        </div>

        {/* ── Section: Files ── */}
        <div className="card-section">
          <div className="section-title">Game Files</div>
          <div className="file-pickers-grid">
            <FilePicker label="SPR" ext=".spr" file={sprFile} required
              onChange={setSprFile} id="spr" />
            <FilePicker label="DAT" ext=".dat" file={datFile} required
              onChange={setDatFile} id="dat" />
            <FilePicker label="OTB" ext=".otb" file={otbFile} required={otbRequired}
              onChange={setOtbFile} id="otb"
              disabled={!otbRequired} />
          </div>
        </div>

        {/* ── Section: Options ── */}
        <div className="card-section">
          <div className="section-title">Options</div>
          <div className="options-grid">
            <ToggleRow
              id="onlyPickable"
              checked={options.onlyPickable}
              onChange={() => toggleOption('onlyPickable')}
              title="Only pickable items"
              desc="Skip ground/wall tiles"
            />
            <ToggleRow
              id="forceExtended"
              checked={options.forceExtendedSprites}
              onChange={() => toggleOption('forceExtendedSprites')}
              title="Extended sprites"
              desc="OTC: GameSpritesU32"
            />
            <ToggleRow
              id="transparency"
              checked={options.enableTransparency}
              onChange={() => toggleOption('enableTransparency')}
              title="Transparency"
              desc="OTC: GameSpritesAlphaChannel"
            />
            <ToggleRow
              id="enhancedAnim"
              checked={options.enableEnhancedAnimations}
              onChange={() => toggleOption('enableEnhancedAnimations')}
              title="Enhanced animations"
              desc="OTC: GameEnhancedAnimations"
            />
            <ToggleRow
              id="idleAnim"
              checked={options.enableIdleAnimations}
              onChange={() => toggleOption('enableIdleAnimations')}
              title="Frame groups / idle"
              desc="OTC: GameIdleAnimations"
            />
            <ToggleRow
              id="useDatIds"
              checked={options.useDatItemIds}
              onChange={() => toggleOption('useDatItemIds')}
              title="Use .dat item IDs"
              desc="No items.otb required"
            />
          </div>
        </div>

        {/* ── Progress ── */}
        <div className="progress-section">
          <div className="progress-header">
            <span className="progress-label">Progress</span>
            <span className={`progress-state ${phaseStateClass}`}>{phaseLabel}</span>
          </div>
          {(isGenerating || phase === 'done') && (
            <div className="progress-bar-track">
              <div className="progress-bar-fill" style={{ width: `${progressPct}%` }} />
            </div>
          )}
          <div className="progress-text">{statusMsg}</div>
          {logs.length > 0 && (
            <div className="log-area">
              {logs.map(l => (
                <div key={l.id} className={`log-entry ${l.type}`}>{l.msg}</div>
              ))}
            </div>
          )}
        </div>

        {/* ── Actions ── */}
        <div className="actions-row">
          <button
            id="loadFiles"
            className="btn btn-primary"
            disabled={!canLoad || isLoading || isGenerating}
            onClick={handleLoad}
          >
            {isLoading ? <><span className="spinner" /> Loading…</> : '⚡ LOAD FILES'}
          </button>
          <button
            id="generateImages"
            className="btn btn-secondary"
            disabled={!canGenerate || isGenerating}
            onClick={handleGenerate}
          >
            {isGenerating
              ? <><span className="spinner" /> Generating…</>
              : '🎨 GENERATE IMAGES'}
          </button>
        </div>
      </div>

      {/* ── Footer ── */}
      <footer className="app-footer">
        <p>
          <a href="https://github.com/gesior/open-tibia-library" target="_blank" rel="noreferrer">
            open-tibia-library
          </a>{' '}
          by Gesior · MIT License
          &nbsp;·&nbsp;
          Need animations? Use{' '}
          <a href="https://item-images.ots.me/png-to-gif-converter/" target="_blank" rel="noreferrer">
            png-to-gif-converter
          </a>
        </p>
      </footer>
    </div>
  );
}

// ── Sub-Components ────────────────────────────────────────────

interface FilePickerProps {
  id: string;
  label: string;
  ext: string;
  file: File | null;
  required: boolean;
  onChange: (f: File | null) => void;
  disabled?: boolean;
}

function FilePicker({ id, label, ext, file, required, onChange, disabled }: FilePickerProps) {
  return (
    <div className="file-picker-item">
      <label className="file-picker-label" htmlFor={id}>{label} File</label>
      <div className={`file-picker-drop ${file ? 'has-file' : ''} ${disabled ? 'disabled' : ''}`}
           style={disabled ? { opacity: 0.4, pointerEvents: 'none' } : {}}>
        <span className="file-req-badge" style={required ? {} : { opacity: 0 }}>
          {required ? 'REQUIRED' : 'OPTIONAL'}
        </span>
        <input
          id={id}
          type="file"
          accept={ext}
          onChange={e => onChange(e.target.files?.[0] ?? null)}
        />
        <span className="file-picker-icon">
          {file ? '📄' : '📂'}
        </span>
        <span className="file-picker-ext">{ext.toUpperCase()}</span>
        <span className={`file-picker-name ${file ? '' : 'empty'}`}>
          {file ? file.name : `No ${ext} selected`}
        </span>
      </div>
    </div>
  );
}

interface ToggleRowProps {
  id: string;
  checked: boolean;
  onChange: () => void;
  title: string;
  desc: string;
}

function ToggleRow({ id, checked, onChange, title, desc }: ToggleRowProps) {
  return (
    <label className={`toggle-row ${checked ? 'active' : ''}`} htmlFor={id}>
      <div className="toggle-switch">
        <input id={id} type="checkbox" checked={checked} onChange={onChange} />
        <div className="toggle-track" />
        <div className="toggle-thumb" />
      </div>
      <div className="toggle-info">
        <div className="toggle-title">{title}</div>
        <div className="toggle-desc">{desc}</div>
      </div>
    </label>
  );
}
