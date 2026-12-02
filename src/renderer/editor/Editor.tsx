import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildAtoms,
  clampCenter,
  editDuration,
  editToSource,
  formatTime,
  nextRangeStart,
  outputDuration,
  previewTransform,
  sourceToEdit,
  speedAt,
  zoomAt,
} from '../../shared/timeline.ts';
import { useStore } from '../store.ts';
import { Timeline } from './Timeline.tsx';

export function Editor() {
  const {
    mediaUrl,
    sourcePath,
    edit,
    detail,
    chapter,
    quality,
    removeSpeedRegion,
    updateZoomRegion,
    removeZoomRegion,
    setTrim,
    startExport,
    cancelExport,
    exporting,
    exportProgress,
    exportError,
    exportedPath,
  } = useStore();

  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [editTime, setEditTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);

  /**
   * Uma selecao so, das duas faixas juntas.
   *
   * Antes eram dois estados independentes, e escolher um nao limpava o outro:
   * com um zoom selecionado antes, apertar Del num trecho de camera lenta
   * apagava os dois. Guardar tipo + id impede que sobrem duas selecoes vivas.
   */
  const [sel, setSel] = useState<{ tipo: 'lenta' | 'zoom'; id: string } | null>(null);

  const selRegion = sel?.tipo === 'lenta' ? sel.id : null;
  const selZoom = sel?.tipo === 'zoom' ? sel.id : null;
  const setSelRegion = (id: string | null) => setSel(id ? { tipo: 'lenta', id } : null);
  const setSelZoom = (id: string | null) => setSel(id ? { tipo: 'zoom', id } : null);

  const total = editDuration(edit.ranges);
  const trimStart = edit.trim?.start ?? 0;
  const trimEnd = edit.trim?.end ?? total;
  const file = chapter?.files[quality];
  const frameStep = 1 / (file?.frameRate || 30);
  const aspect = file?.width && file.height ? file.width / file.height : 16 / 9;
  const minTrim = Math.min(total, frameStep);
  const outDur = useMemo(
    () => outputDuration(buildAtoms(edit.ranges, edit.speedRegions, edit.trim)),
    [edit.ranges, edit.speedRegions, edit.trim],
  );

  const seek = useCallback(
    (t: number) => {
      const clamped = Math.min(Math.max(0, t), total);
      setEditTime(clamped);
      if (video.current) video.current.currentTime = editToSource(clamped, edit.ranges);
    },
    [total, edit.ranges],
  );

  /**
   * O preview toca o arquivo ORIGINAL: a cada quadro convertemos a posicao para
   * tempo de edicao e, ao sair de um trecho selecionado, pulamos para o proximo.
   * Assim o editor abre na hora, sem renderizar nenhum arquivo intermediario.
   */
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    let raf = 0;

    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (el.paused || el.seeking) return;
      const src = el.currentTime;
      const mapped = sourceToEdit(src, edit.ranges);
      const finish = () => {
        el.pause();
        // O fim é exclusivo. Mostra um quadro mantido mesmo nas emendas de versículos.
        el.currentTime = editToSource(Math.max(trimStart, trimEnd - frameStep), edit.ranges);
        setEditTime(trimEnd);
      };

      if (mapped === null) {
        const next = nextRangeStart(src, edit.ranges);
        if (next === null || (sourceToEdit(next, edit.ranges) ?? total) >= trimEnd) {
          finish();
        } else {
          el.currentTime = next;
        }
      } else if (mapped >= trimEnd) {
        finish();
      } else {
        setEditTime(mapped);
        // camera lenta ao vivo, para conferir o ritmo antes de exportar
        const s = speedAt(mapped, edit.speedRegions);
        if (Math.abs(el.playbackRate - s) > 1e-3) el.playbackRate = s;
      }
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [edit.ranges, edit.speedRegions, frameStep, total, trimStart, trimEnd]);

  /**
   * Posicao inicial do preview. Estes videos abrem com cerca de um segundo de
   * tela preta, entao parar exatamente em 0 faz o editor parecer quebrado —
   * avanca um pouco para cair num frame com imagem. So afeta o preview; os
   * trechos usados na exportacao continuam intactos.
   */
  useEffect(() => {
    const el = video.current;
    if (!el || !edit.ranges.length) return;
    const apply = () => {
      const first = edit.ranges[0];
      const pos = first.start < 0.5 ? Math.min(1, (first.end - first.start) / 2) : 0;
      seek(pos);
    };
    if (el.readyState >= 1) apply();
    else el.addEventListener('loadedmetadata', apply, { once: true });
    return () => el.removeEventListener('loadedmetadata', apply);
  }, [edit.ranges, seek]);

  const toggle = () => {
    const el = video.current;
    if (!el || !total || videoError) return;
    if (el.paused) {
      const start = editTime < trimStart || editTime >= trimEnd ? trimStart : editTime;
      if (start !== editTime) seek(start);
      el.playbackRate = speedAt(start, edit.speedRegions);
      void el.play().catch(() => setPlaying(false));
    } else {
      el.pause();
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        (e.target instanceof HTMLElement &&
          (e.target.closest('dialog[open], input, textarea, select, [contenteditable]') ||
            (e.code === 'Space' && e.target.closest('button, a, [role="button"]'))))
      )
        return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) toggle();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        video.current?.pause();
        seek(editTime + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 5 : frameStep));
      } else if (e.key === 'Delete' && sel) {
        // apaga so o que esta selecionado agora, nunca os dois
        if (sel.tipo === 'lenta') removeSpeedRegion(sel.id);
        else removeZoomRegion(sel.id);
        setSel(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Mesmo enquadramento que o ffmpeg produz: a janela visivel mede 1/zoom do
  // quadro e e presa nas bordas para nao mostrar area vazia.
  const z = zoomAt(editTime, edit.zoomRegions);

  const markTrim = (edge: 'start' | 'end') => {
    video.current?.pause();
    if (edge === 'start' && trimEnd - editTime >= minTrim - 1e-6) {
      setTrim(editTime === 0 && trimEnd === total ? undefined : { start: editTime, end: trimEnd });
    } else if (edge === 'end' && editTime - trimStart >= minTrim - 1e-6) {
      setTrim(trimStart === 0 && editTime === total ? undefined : { start: trimStart, end: editTime });
    }
  };

  /** Faixa de zoom que vale no instante atual, se houver. */
  const zoomAqui = edit.zoomRegions.find((r) => editTime >= r.start && editTime <= r.end) ?? null;

  /** Converte a posicao do cursor para fracao 0..1 dentro do quadro exibido. */
  const cursorNoQuadro = (clientX: number, clientY: number) => {
    const el = frame.current;
    if (!el) return { u: 0.5, v: 0.5 };
    const r = el.getBoundingClientRect();
    return {
      u: Math.min(1, Math.max(0, (clientX - r.left) / r.width)),
      v: Math.min(1, Math.max(0, (clientY - r.top) / r.height)),
    };
  };

  /**
   * Scroll aproxima e afasta mantendo fixo o ponto sob o cursor — o mesmo
   * comportamento de mapas, que e o que as pessoas ja esperam.
   */
  useEffect(() => {
    const el = frame.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      if (!zoomAqui) return;
      e.preventDefault();
      // Ajusta o ALVO da faixa, nao o valor interpolado: parado dentro de uma
      // rampa, o zoom visivel e parcial, e usa-lo como base faria cada scroll
      // render um passo diferente.
      const base = zoomAqui;
      const alvo = Math.min(4, Math.max(1, base.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
      const centro = clampCenter(base.zoom, base.cx, base.cy);

      const { u, v } = cursorNoQuadro(e.clientX, e.clientY);
      // ponto do quadro que esta sob o cursor agora
      const larguraAtual = 1 / base.zoom;
      const pontoX = centro.cx - larguraAtual / 2 + u * larguraAtual;
      const pontoY = centro.cy - larguraAtual / 2 + v * larguraAtual;
      // reposiciona para esse mesmo ponto continuar sob o cursor
      const larguraNova = 1 / alvo;
      const novo = clampCenter(
        alvo,
        pontoX - u * larguraNova + larguraNova / 2,
        pontoY - v * larguraNova + larguraNova / 2,
      );

      const id = zoomAqui.id;
      updateZoomRegion(id, { zoom: alvo, cx: novo.cx, cy: novo.cy });
      setSelZoom(id);
    };

    // precisa ser nao-passivo para o preventDefault valer
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAqui, updateZoomRegion]);

  /** Arrastar move o enquadramento junto com o cursor, como arrastar uma foto. */
  const startPan = (e: React.PointerEvent) => {
    const atual = zoomAqui;
    if (!atual || atual.zoom <= 1.001) return; // sem zoom nao ha para onde mover
    e.preventDefault();

    const el = video.current;
    const larguraLayout = el?.offsetWidth ?? 1;
    const alturaLayout = el?.offsetHeight ?? 1;
    const inicio = clampCenter(atual.zoom, atual.cx, atual.cy);
    const x0 = e.clientX;
    const y0 = e.clientY;
    const id = atual.id;
    setSelZoom(id);
    setPanning(true);

    const mover = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / (larguraLayout * atual.zoom);
      const dy = (ev.clientY - y0) / (alturaLayout * atual.zoom);
      const novo = clampCenter(atual.zoom, inicio.cx - dx, inicio.cy - dy);
      updateZoomRegion(id, { cx: novo.cx, cy: novo.cy });
    };
    const soltar = () => {
      setPanning(false);
      window.removeEventListener('pointermove', mover);
      window.removeEventListener('pointerup', soltar);
    };
    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', soltar);
  };

  const temZoom = z.zoom > 1.001;

  return (
    <div className="editor">
      <div className="editor-header">
        <strong>
          {detail?.name} {chapter?.track}
        </strong>
        <span className="time">
          Duração final <b>{formatTime(outDur)}</b>
        </span>
        <div className="spacer" />
        <div className="export-actions">
          {exporting ? (
            <>
              <div className="export-progress" role="status" aria-label="Exportando vídeo">
                <div className="bar">
                  <i style={{ width: `${(exportProgress?.percent ?? 0) * 100}%` }} />
                </div>
                <div className="stat">
                  <span>{((exportProgress?.percent ?? 0) * 100).toFixed(0)}%</span>
                  <b>{exportProgress?.speed ?? ''}</b>
                </div>
              </div>
              <button className="danger" onClick={cancelExport}>
                Cancelar
              </button>
            </>
          ) : (
            <button className="primary" onClick={startExport} disabled={!outDur || !!videoError}>
              Gerar vídeo final
            </button>
          )}
          {exportError && <div className="notice err">{exportError}</div>}
          {exportedPath && !exporting && (
            <div className="notice ok">
              Pronto!{' '}
              <a
                href="#"
                style={{ color: 'inherit' }}
                onClick={(e) => {
                  e.preventDefault();
                  window.api.reveal(exportedPath);
                }}
              >
                Mostrar na pasta
              </a>
            </div>
          )}
        </div>
      </div>
      <div className="stage">
        <div className="viewport">
          <div
            ref={frame}
            className="frame"
            onPointerDown={startPan}
            style={{
              width: `min(100%, calc(100cqh * ${aspect}))`,
              aspectRatio: aspect,
              cursor: temZoom ? (panning ? 'grabbing' : 'grab') : 'default',
            }}
            title={zoomAqui ? 'Role para aproximar ou arraste para reenquadrar.' : undefined}
          >
            <video
              ref={video}
              src={mediaUrl ?? undefined}
              // sem zoom nao aplica transform nenhum: evita criar uma camada de
              // composicao no elemento de video sem necessidade
              style={
                temZoom
                  ? {
                      transform: previewTransform(z.zoom, z.cx, z.cy),
                      transformOrigin: '0 0',
                    }
                  : undefined
              }
              onError={() => {
                const err = video.current?.error;
                setVideoError(
                  `Não consegui abrir o vídeo baixado (código ${err?.code ?? '?'}). ` +
                    `O arquivo está em ${sourcePath ?? '?'}.`,
                );
              }}
              onLoadedMetadata={() => setVideoError(null)}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => {
                setPlaying(false);
                setEditTime(trimEnd);
              }}
            />
            {videoError && (
              <div className="notice err" style={{ position: 'absolute', inset: 12, height: 'fit-content' }}>
                {videoError}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="transport">
        <button onClick={toggle} disabled={!total || !!videoError}>
          {playing ? '❚❚ Pausar' : '▶ Reproduzir'}
        </button>
        <button
          title="Quadro anterior"
          aria-label="Quadro anterior"
          onClick={() => {
            video.current?.pause();
            seek(editTime - frameStep);
          }}
        >
          ←
        </button>
        <button
          title="Próximo quadro"
          aria-label="Próximo quadro"
          onClick={() => {
            video.current?.pause();
            seek(editTime + frameStep);
          }}
        >
          →
        </button>
        <span className="time">
          <b>{formatTime(editTime)}</b> / {formatTime(total)}
        </span>
        <div className="spacer" />
        <span className="time">Espaço reproduz · ←/→ ajusta um quadro</span>
      </div>

      <Timeline
        editTime={editTime}
        onSeek={seek}
        onScrubStart={() => video.current?.pause()}
        onMarkTrim={markTrim}
        onClearTrim={() => setTrim()}
        canMarkStart={!exporting && total > 0 && trimEnd - editTime >= minTrim - 1e-6}
        canMarkEnd={!exporting && total > 0 && editTime - trimStart >= minTrim - 1e-6}
        exporting={exporting}
        selectedRegion={selRegion}
        setSelectedRegion={setSelRegion}
        selectedZoom={selZoom}
        setSelectedZoom={setSelZoom}
      />
    </div>
  );
}
