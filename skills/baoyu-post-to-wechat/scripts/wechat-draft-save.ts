export const draftSaveSelector = '#js_submit button, button#js_submit';

export const draftVisibility = `node => {
  for (let el = node; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (el.hidden || el.hasAttribute('inert') || el.getAttribute('aria-hidden') === 'true'
      || style.display === 'none' || style.opacity === '0' || style.contentVisibility === 'hidden' || ['hidden', 'collapse'].includes(style.visibility)) return false;
  }
  return true;
}`;

// Outside the known save control, only the unambiguous draft-specific labels qualify.
export function draftSaveButton(allowUnscoped = false): string {
  return `(() => {
    const visible = ${draftVisibility};
    const scoped = [...document.querySelectorAll(${JSON.stringify(draftSaveSelector)})];
    const draftLabel = button => ['保存草稿', '保存为草稿'].includes(button.textContent.trim());
    const matches = scoped.length || !${allowUnscoped}
      ? scoped
      : [...document.querySelectorAll('button')].filter(button => visible(button) && draftLabel(button));
    if (matches.length !== 1) return null;
    const button = matches[0];
    if (!visible(button) || button.disabled || button.hasAttribute('disabled')
      || button.closest('[aria-disabled="true"]')) return null;
    return draftLabel(button) || (scoped.length === 1 && button.textContent.trim() === '保存') ? button : null;
  })()`;
}

export function clickDraftSaveButton(allowUnscoped = false): string {
  return `(() => {
    const button = ${draftSaveButton(allowUnscoped)};
    if (!button) return false;
    button.click();
    return true;
  })()`;
}

const saveNotice = `(() => {
  const visible = ${draftVisibility};
  const messages = [...document.querySelectorAll('.weui-desktop-toast, .weui-desktop-toptips, .js_tips, [class*=toast]')]
    .filter(visible).map(el => (el.innerText || el.textContent || '').trim());
  if (messages.some(text => /保存.*失败|未(?:能)?保存.*成功|保存.*未成功/.test(text))) return 'failed';
  return messages.some(text => /保存(?:草稿)?成功|草稿保存成功/.test(text)) ? 'saved' : 'waiting';
})()`;

export async function saveDraftWithToast(
  evaluate: (expression: string) => Promise<unknown>,
  { allowUnscoped = false, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)) } = {},
): Promise<void> {
  const unknown = 'Draft save unconfirmed; result is unknown. Read the existing draft before retrying.';
  const dispatch = await evaluate(`(() => {
    if (${saveNotice} !== 'waiting') return 'stale';
    return ${clickDraftSaveButton(allowUnscoped)} ? 'clicked' : 'missing';
  })()`).catch(() => { throw new Error(unknown); });
  if (dispatch === 'stale') throw new Error('Stale save notice; cannot verify a new save');
  if (dispatch === 'missing') throw new Error('Cannot identify the draft save button');
  if (dispatch !== 'clicked') throw new Error(unknown);
  for (let attempt = 0; attempt < 60; attempt++) {
    const status = await evaluate(saveNotice).catch(() => { throw new Error(unknown); });
    if (status === 'failed') throw new Error('Draft save failed');
    if (status === 'saved') return;
    await sleep(500);
  }
  throw new Error(unknown);
}
