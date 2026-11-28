import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { STATUS } from "../labels";
import type { SessionStatus } from "../types";

export function Pill({ status }: { status: SessionStatus }) {
  const s = STATUS[status];
  return <span className={`pill ${s.cls}`}>{s.label}</span>;
}

export function MachineTag({ name, color }: { name: string; color: string }) {
  return (
    <span className="mach">
      <span className="mdot" style={{ background: color }} />
      {name}
    </span>
  );
}

// --- petites notifications en bas de l'écran ---------------------------------------
const ToastContext = createContext<(text: string) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const show = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {toasts.map((t) => (
        <div key={t.id} className="toast" role="status">
          {t.text}
        </div>
      ))}
    </ToastContext.Provider>
  );
}
