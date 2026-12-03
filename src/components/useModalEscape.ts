import { useEffect, useRef } from 'react';
import { registerModal } from '../core/modalStack';

/** 弹窗打开时登记 Esc：App 的全局快捷键会先关它，不继续清选择/退试玩。 */
export function useModalEscape(active: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!active) return;
    return registerModal(() => close.current());
  }, [active]);
}
