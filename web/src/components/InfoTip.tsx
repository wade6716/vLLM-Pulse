import { Info } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface InfoTipProps {
  title: string;
  formula?: string;
  description: string;
  className?: string;
}

const TOOLTIP_WIDTH = 312;
const VIEWPORT_MARGIN = 12;

export function InfoTip({ title, formula, description, className = '' }: InfoTipProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; above: boolean }>({
    left: 0,
    top: 0,
    above: false,
  });

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - TOOLTIP_WIDTH - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(VIEWPORT_MARGIN, rect.left + rect.width / 2 - TOOLTIP_WIDTH / 2), maxLeft);
    const placeAbove = rect.bottom + 165 > window.innerHeight;
    const top = placeAbove ? rect.top - 8 : rect.bottom + 8;
    setCoords({ left, top, above: placeAbove });
  }, []);

  const handleOpen = () => {
    updatePosition();
    setOpen(true);
  };

  const handleClose = () => {
    setOpen(false);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`${title}指标说明`}
        onMouseEnter={handleOpen}
        onMouseLeave={handleClose}
        onFocus={handleOpen}
        onBlur={handleClose}
        className={`inline-flex items-center justify-center rounded-full p-0.5 text-white/20 group-hover:text-white/45 hover:!text-[#64D2FF] hover:bg-[#0A84FF]/12 focus:outline-none focus:text-[#64D2FF] transition-all duration-150 cursor-help shrink-0 select-none ${className}`}
      >
        <Info className="w-3 h-3 stroke-[1.85]" />
      </button>

      {open &&
        createPortal(
          <div
            role="tooltip"
            style={{
              position: 'fixed',
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              width: `${TOOLTIP_WIDTH}px`,
              transform: coords.above ? 'translateY(-100%)' : 'none',
              zIndex: 9999,
              pointerEvents: 'none',
            }}
          >
            <div
              className="relative px-3.5 py-3 text-left rounded-[14px] animate-popover-in"
              style={{
                background:
                  'linear-gradient(180deg, rgba(255, 255, 255, 0.055) 0%, rgba(255, 255, 255, 0.01) 30%, transparent 100%), rgba(22, 24, 30, 0.94)',
                backdropFilter: 'blur(30px) saturate(180%)',
                WebkitBackdropFilter: 'blur(30px) saturate(180%)',
                border: '1px solid rgba(255, 255, 255, 0.13)',
                boxShadow:
                  '0 22px 50px -8px rgba(0, 0, 0, 0.78), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
              }}
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-[14%] top-0 h-px"
                style={{
                  background:
                    'linear-gradient(90deg, transparent, rgba(100, 210, 255, 0.45), transparent)',
                }}
              />
              <div className="flex items-center gap-2">
                <span className="w-0.5 h-3 rounded-full bg-gradient-to-b from-[#64D2FF] to-[#0A84FF] shrink-0" />
                <div className="text-xs font-semibold text-[#F5F5F7] tracking-tight">{title}</div>
              </div>
              {formula && (
                <div className="inline-block mt-2 px-2 py-1 rounded-lg bg-black/40 border border-white/[0.08] text-[10px] mono-nums text-[#64D2FF] break-all leading-snug">
                  {formula}
                </div>
              )}
              <p className="text-[11.5px] leading-relaxed text-white/75 mt-2">{description}</p>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
