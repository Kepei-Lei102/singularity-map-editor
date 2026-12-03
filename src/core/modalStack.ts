/** 打开中的弹窗按后进先出登记；Esc 先关最上面那层，不顺手清掉地图选择。 */
const stack: Array<() => void> = [];

export function registerModal(close: () => void): () => void {
  stack.push(close);
  return () => {
    const i = stack.lastIndexOf(close);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** 关一层并返回 true；没有弹窗时返回 false。 */
export function closeTopModal(): boolean {
  const close = stack[stack.length - 1];
  if (!close) return false;
  close();
  return true;
}
