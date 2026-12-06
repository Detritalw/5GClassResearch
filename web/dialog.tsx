import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

export type DialogOptions = {
  title?: string;
  message: ReactNode;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  alert?: boolean;
  prompt?: boolean;
  defaultValue?: string;
  placeholder?: string;
};
type Request = DialogOptions & { resolve: (value: unknown) => void };

const queue: Request[] = [];
let wake: (() => void) | null = null;

export function confirmDialog(input: string | DialogOptions): Promise<boolean> {
  const options = typeof input === 'string' ? { message: input } : input;
  if (!wake) return Promise.resolve(false);
  return new Promise(resolve => {
    queue.push({ ...options, resolve: value => resolve(value === true) });
    wake?.();
  });
}

export function alertDialog(input: string | DialogOptions): Promise<void> {
  const options = typeof input === 'string' ? { message: input } : input;
  if (!wake) return Promise.resolve();
  return new Promise<void>(resolve => {
    queue.push({ ...options, alert: true, resolve: () => resolve() });
    wake?.();
  });
}

export function promptDialog(input: string | DialogOptions): Promise<string | null> {
  const options = typeof input === 'string' ? { message: input } : input;
  if (!wake) return Promise.resolve(null);
  return new Promise(resolve => {
    queue.push({ ...options, prompt: true, resolve: value => resolve(typeof value === 'string' ? value : null) });
    wake?.();
  });
}

export function DialogHost({ variant = 'modal' }: { variant?: 'modal' | 'bubble' }) {
  const [current, setCurrent] = useState<Request | null>(null);
  const [input, setInput] = useState('');
  const confirmRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const pump = () => setCurrent(previous => previous || queue[0] || null);
    wake = pump;
    pump();
    return () => { if (wake === pump) wake = null; };
  }, []);

  const inputRefValue = useRef('');
  useEffect(() => {
    const initial = current?.defaultValue || '';
    inputRefValue.current = initial;
    setInput(initial);
    if (!current) return;
    (current.prompt ? inputRef.current : confirmRef.current)?.focus();
  }, [current]);

  const settle = (value: boolean) => {
    const request = queue.shift();
    request?.resolve(request.prompt ? (value ? inputRefValue.current : null) : value);
    setCurrent(queue[0] || null);
  };

  useEffect(() => {
    if (!current) return;
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        settle(current.alert === true);
      } else if (event.key === 'Enter' && current.prompt) {
        event.preventDefault();
        settle(true);
      } else if (event.key === 'Enter' && !current.prompt) {
        if ((document.activeElement as HTMLElement | null)?.tagName === 'BUTTON') return;
        event.preventDefault();
        settle(true);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [current]);

  if (!current) return null;
  const alert = current.alert === true;
  return <div className={'dialog-layer ' + variant} role="presentation" onClick={event => { if (event.target === event.currentTarget && !alert) settle(false); }}>
    <section className="dialog-card" role="dialog" aria-modal="true" aria-label={current.title || (alert ? '提示' : '确认')}>
      {current.title && <h2>{current.title}</h2>}
      <div className="dialog-message">{current.message}</div>
      {current.prompt && <input ref={inputRef} className="dialog-input" value={input} placeholder={current.placeholder} onChange={event => { inputRefValue.current = event.target.value; setInput(event.target.value); }} />}
      <div className="dialog-actions">
        {!alert && <button type="button" onClick={() => settle(false)}>{current.cancelText || '取消'}</button>}
        <button ref={confirmRef} type="button" className={current.danger ? 'danger' : 'primary'} onClick={() => settle(true)}>{current.confirmText || (alert ? '知道了' : '确认')}</button>
      </div>
    </section>
  </div>;
}