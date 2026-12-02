import { useCallback, useEffect, useRef, useState } from 'react';
import { editDuration, formatTime, regionGapAt } from '../../shared/timeline.ts';
import type { SourceRange } from '../../shared/types.ts';
import { useStore } from '../store.ts';

interface Props {
  editTime: number;
  onSeek: (t: number) => void;
  onScrubStart: () => void;
  onMarkTrim: (edge: 'start' | 'end') => void;
  onClearTrim: () => void;
  canMarkStart: boolean;
  canMarkEnd: boolean;
  exporting: boolean;
  selectedRegion: string | null;
  setSelectedRegion: (id: string | null) => void;
  selectedZoom: string | null;
  setSelectedZoom: (id: string | null) => void;
}

type Lane = 'speed' | 'zoom';

type Drag =
  | ({
      lane: Lane;
      bounds: SourceRange;
    } & (
      | { kind: 'new'; from: number; to: number }
      | { kind: 'move'; id: string; grabOffset: number; width: number }
      | { kind: 'edge'; id: string; edge: 'l' | 'r' }
    ))
  | { kind: 'scrub' };

const clampTime = (t: number, bounds: SourceRange) => Math.max(bounds.start, Math.min(t, bounds.end));

/** Marcas de tempo espacadas conforme a duracao, para nao virar sopa. */
function tickStep(total: number): number {
  for (const s of [1, 2, 5, 10, 15, 30, 60, 120, 300, 600]) {
    if (total / s <= 12) return s;
  }
  return 900;
}

export function Timeline({
  editTime,
  onSeek,
  onScrubStart,
  onMarkTrim,
  onClearTrim,
  canMarkStart,
  canMarkEnd,
  exporting,
  selectedRegion,
  setSelectedRegion,
  selectedZoom,
  setSelectedZoom,
}: Props) {
  const edit = useStore((s) => s.edit);
  const addSpeedRegion = useStore((s) => s.addSpeedRegion);
  const updateSpeedRegion = useStore((s) => s.updateSpeedRegion);
  const removeSpeedRegion = useStore((s) => s.removeSpeedRegion);
  const addZoomRegion = useStore((s) => s.addZoomRegion);
  const updateZoomRegion = useStore((s) => s.updateZoomRegion);
  const removeZoomRegion = useStore((s) => s.removeZoomRegion);

  const total = editDuration(edit.ranges);
  const { start, end } = edit.trim ?? { start: 0, end: total };
  const speed = edit.speedRegions.find((r) => r.id === selectedRegion);
  const zoom = edit.zoomRegions.find((r) => r.id === selectedZoom);
  const lanes = useRef<Record<Lane, HTMLDivElement | null>>({ speed: null, zoom: null });
  const [drag, setDrag] = useState<Drag | null>(null);

  const pct = (t: number) => `${total ? (t / total) * 100 : 0}%`;

  const timeAt = useCallback(
    (clientX: number, el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      return f * total;
    },
    [total],
  );

  // O movimento e escutado na janela toda: assim arrastar para fora da faixa
  // continua funcionando em vez de travar na borda.
  useEffect(() => {
    if (!drag) return;

    const move = (e: PointerEvent) => {
      const el = drag.kind === 'scrub' ? lanes.current.speed : lanes.current[drag.lane];
      if (!el) return;
      const t = timeAt(e.clientX, el);

      if (drag.kind === 'scrub') return onSeek(t);
      const { bounds } = drag;
      if (drag.kind === 'new') return setDrag({ ...drag, to: clampTime(t, bounds) });

      const atualizar = drag.lane === 'speed' ? updateSpeedRegion : updateZoomRegion;
      const lista = drag.lane === 'speed' ? edit.speedRegions : edit.zoomRegions;

      if (drag.kind === 'move') {
        if (drag.width >= bounds.end - bounds.start) return;
        const latestStart = bounds.end - drag.width;
        const start = clampTime(t - drag.grabOffset, { start: bounds.start, end: latestStart });
        atualizar(drag.id, {
          start,
          end: start === latestStart ? bounds.end : Math.min(start + drag.width, bounds.end),
        });
      } else {
        const r = lista.find((x) => x.id === drag.id);
        if (!r) return;
        if (drag.edge === 'l') {
          atualizar(drag.id, { start: clampTime(t, { start: bounds.start, end: r.end - 0.1 }) });
        } else {
          atualizar(drag.id, { end: clampTime(t, { start: Math.min(r.start + 0.1, bounds.end), end: bounds.end }) });
        }
      }
    };

    const up = (e: PointerEvent) => {
      if (drag.kind === 'new') {
        const el = lanes.current[drag.lane];
        const to = el ? clampTime(timeAt(e.clientX, el), drag.bounds) : drag.to;
        const [a, b] = [drag.from, to].sort((x, y) => x - y);
        // arrasto muito curto costuma ser clique errado, nao uma faixa
        if (b - a > 0.25) {
          if (drag.lane === 'speed') setSelectedRegion(addSpeedRegion({ start: a, end: b, speed: 0.5 }));
          else setSelectedZoom(addZoomRegion({ start: a, end: b, zoom: 1.8, cx: 0.5, cy: 0.45 }));
          onSeek((a + b) / 2);
        } else {
          onSeek(drag.from);
        }
      }
      setDrag(null);
    };
    const cancel = () => setDrag(null);

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  }, [
    drag,
    edit.speedRegions,
    edit.zoomRegions,
    timeAt,
    onSeek,
    addSpeedRegion,
    updateSpeedRegion,
    addZoomRegion,
    updateZoomRegion,
    setSelectedRegion,
    setSelectedZoom,
  ]);

  const step = tickStep(total);
  const ticks: number[] = [];
  for (let t = 0; t <= total + 1e-6; t += step) ticks.push(t);

  // fronteiras entre trechos cortados, em tempo de edicao
  const cuts: number[] = [];
  let acc = 0;
  for (const r of edit.ranges.slice(0, -1)) {
    acc += r.end - r.start;
    cuts.push(acc);
  }

  const dragBounds = (lane: Lane, time: number, id?: string) =>
    regionGapAt(time, total, lane === 'zoom' ? edit.zoomRegions : edit.speedRegions, id);

  /** Uma faixa arrastavel, com alcas nas duas pontas. */
  const faixa = (
    lane: Lane,
    r: { id: string; start: number; end: number },
    rotulo: string,
    selecionado: boolean,
    selecionar: (id: string) => void,
  ) => (
    <div
      key={r.id}
      role="button"
      tabIndex={0}
      aria-pressed={selecionado}
      aria-label={`${lane === 'speed' ? 'Câmera lenta' : 'Zoom'} ${rotulo}, de ${formatTime(r.start)} a ${formatTime(r.end)}`}
      className={`region${lane === 'zoom' ? ' zoomregion' : ''}${selecionado ? ' sel' : ''}`}
      style={{ left: pct(r.start), width: pct(r.end - r.start) }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        onScrubStart();
        selecionar(r.id);
        onSeek((r.start + r.end) / 2);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        onScrubStart();
        selecionar(r.id);
        if (!selecionado) onSeek((r.start + r.end) / 2);
        const el = lanes.current[lane];
        const bounds = dragBounds(lane, (r.start + r.end) / 2, r.id);
        if (!el || !bounds) return;
        setDrag({
          kind: 'move',
          lane,
          bounds,
          id: r.id,
          grabOffset: timeAt(e.clientX, el) - r.start,
          width: r.end - r.start,
        });
      }}
    >
      {rotulo}
      {(['l', 'r'] as const).map((edge) => (
        <div
          key={edge}
          className={`handle ${edge}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            onScrubStart();
            selecionar(r.id);
            const bounds = dragBounds(lane, (r.start + r.end) / 2, r.id);
            if (bounds) setDrag({ kind: 'edge', lane, bounds, id: r.id, edge });
          }}
        />
      ))}
    </div>
  );

  /** Fundo de uma faixa: cria por arrasto e limpa a selecao ao clicar no vazio. */
  const fundoDaFaixa = (lane: Lane) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.button !== 0) return;
    onScrubStart();
    const t = timeAt(e.clientX, e.currentTarget);
    if (lane === 'speed') setSelectedRegion(null);
    else setSelectedZoom(null);
    const bounds = dragBounds(lane, t);
    if (bounds) setDrag({ kind: 'new', lane, bounds, from: t, to: t });
  };

  const scrub = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    onScrubStart();
    onSeek(timeAt(e.clientX, e.currentTarget));
    setDrag({ kind: 'scrub' });
  };

  return (
    <div className="timeline">
      <div className="trim-toolbar">
        <div className="trim-status">
          <strong>Corte do vídeo</strong>
          <span className="time" aria-live="polite">
            {edit.trim ? `${formatTime(start)} – ${formatTime(end)}` : 'Sem corte adicional'}
          </span>
        </div>
        <div className="trim-actions">
          <button onClick={() => onMarkTrim('start')} disabled={!canMarkStart}>
            Marcar início
          </button>
          <button onClick={() => onMarkTrim('end')} disabled={!canMarkEnd}>
            Marcar fim
          </button>
          {edit.trim && (
            <button className="ghost" onClick={onClearTrim} disabled={exporting}>
              Limpar corte
            </button>
          )}
        </div>
      </div>
      <p className="trim-hint">Posicione o cursor na linha do tempo e marque o início e o fim que deseja manter.</p>
      <div className="lane ruler" onPointerDown={scrub}>
        {ticks.map((t) => (
          <div key={t} className="tick" style={{ left: pct(t) }}>
            <span>{formatTime(t)}</span>
          </div>
        ))}
        <div className="playhead" style={{ left: pct(editTime) }} />
      </div>
      <div className="lane video-lane" onPointerDown={scrub} title="Clique ou arraste para posicionar o cursor">
        <div className="trim-kept" style={{ left: pct(start), width: pct(end - start) }} />
        {cuts.map((t, i) => (
          <div key={i} className="cutline" style={{ left: pct(t) }} />
        ))}
        <div className="playhead" style={{ left: pct(editTime) }} />
      </div>

      <div className="lane-toolbar">
        <strong className="lane-label slow-label">Câmera lenta</strong>
        {speed ? (
          <div className="lane-controls">
            <label>
              Velocidade
              <input
                type="range"
                min={0.15}
                max={1}
                step={0.05}
                value={speed.speed}
                onChange={(e) => updateSpeedRegion(speed.id, { speed: Number(e.target.value) })}
              />
              <span>{speed.speed.toFixed(2)}×</span>
            </label>
            <button
              className="ghost"
              aria-label="Remover trecho de câmera lenta"
              onClick={() => {
                removeSpeedRegion(speed.id);
                setSelectedRegion(null);
              }}
            >
              Remover
            </button>
          </div>
        ) : (
          <span className="lane-hint">Arraste para criar ou selecione um trecho para ajustar.</span>
        )}
      </div>
      <div
        ref={(el) => {
          lanes.current.speed = el;
        }}
        className="lane"
        onPointerDown={fundoDaFaixa('speed')}
      >
        {edit.speedRegions.map((r) => faixa('speed', r, `${r.speed}×`, selectedRegion === r.id, setSelectedRegion))}
        {drag?.kind === 'new' && drag.lane === 'speed' && (
          <div
            className="region"
            style={{
              left: pct(Math.min(drag.from, drag.to)),
              width: pct(Math.abs(drag.to - drag.from)),
              opacity: 0.6,
            }}
          />
        )}
        <div className="playhead" style={{ left: pct(editTime) }} />
      </div>

      <div className="lane-toolbar">
        <strong className="lane-label zoom-label">Zoom</strong>
        {zoom ? (
          <div className="lane-controls">
            <button
              className="ghost"
              aria-label="Remover trecho de zoom"
              onClick={() => {
                removeZoomRegion(zoom.id);
                setSelectedZoom(null);
              }}
            >
              Remover
            </button>
            <span className="lane-hint">Use a roda ou a pinça no vídeo para ampliar. Arraste para reenquadrar.</span>
          </div>
        ) : (
          <span className="lane-hint">Arraste para criar ou selecione um trecho para ajustar.</span>
        )}
      </div>
      <div
        ref={(el) => {
          lanes.current.zoom = el;
        }}
        className="lane"
        onPointerDown={fundoDaFaixa('zoom')}
      >
        {edit.zoomRegions.map((r) => faixa('zoom', r, `${r.zoom.toFixed(1)}×`, selectedZoom === r.id, setSelectedZoom))}
        {drag?.kind === 'new' && drag.lane === 'zoom' && (
          <div
            className="region zoomregion"
            style={{
              left: pct(Math.min(drag.from, drag.to)),
              width: pct(Math.abs(drag.to - drag.from)),
              opacity: 0.6,
            }}
          />
        )}
        <div className="playhead" style={{ left: pct(editTime) }} />
      </div>
    </div>
  );
}
