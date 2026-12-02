import { useRef } from 'react';
import { DEFAULT_ZOOM_TRANSITION, MAX_ZOOM_TRANSITION, useStore } from './store.ts';

const defaultLabel = DEFAULT_ZOOM_TRANSITION.toLocaleString('pt-BR', { minimumFractionDigits: 2 });

export function Settings() {
  const dialog = useRef<HTMLDialogElement>(null);
  const duration = useRef<HTMLInputElement>(null);
  const zoomTransition = useStore((s) => s.zoomTransition);
  const setZoomTransition = useStore((s) => s.setZoomTransition);

  return (
    <>
      <button
        className="ghost"
        aria-haspopup="dialog"
        onClick={() => {
          if (!dialog.current || !duration.current) return;
          duration.current.value = zoomTransition.toFixed(2);
          dialog.current.showModal();
        }}
      >
        Configurações
      </button>
      <dialog ref={dialog} className="modal settings-dialog" aria-labelledby="settings-title">
        <header className="modal-head">
          <h2 id="settings-title">Configurações</h2>
        </header>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!duration.current) return;
            setZoomTransition(duration.current.valueAsNumber);
            dialog.current?.close();
          }}
        >
          <div className="modal-body settings-body">
            <label htmlFor="zoom-transition">Transição do zoom</label>
            <p id="zoom-transition-help" className="sub">
              Tempo de entrada e de saída do zoom em todos os trechos. O padrão é {defaultLabel} s.
            </p>
            <div className="settings-field">
              <input
                ref={duration}
                id="zoom-transition"
                type="number"
                min={0}
                max={MAX_ZOOM_TRANSITION}
                step={0.01}
                required
                aria-describedby="zoom-transition-help"
                autoFocus
              />
              <span>segundos</span>
            </div>
          </div>
          <footer className="modal-foot">
            <button
              type="button"
              className="ghost"
              onClick={() => {
                if (duration.current) duration.current.value = DEFAULT_ZOOM_TRANSITION.toFixed(2);
              }}
            >
              Restaurar padrão
            </button>
            <div className="spacer" />
            <button type="button" onClick={() => dialog.current?.close()}>
              Cancelar
            </button>
            <button className="primary" type="submit">
              Salvar
            </button>
          </footer>
        </form>
      </dialog>
    </>
  );
}
