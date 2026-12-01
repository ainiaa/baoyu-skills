import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { saveDraftWithToast } from './wechat-draft-save.ts';

function editor(button: string, afterClick?: string, initial = '') {
  const { document } = parseHTML(`<html><body>${button}<div class="weui-desktop-toast">${initial}</div></body></html>`);
  let clicks = 0;
  document.querySelector('button')?.addEventListener('click', () => {
    clicks++;
    if (afterClick) document.querySelector('.weui-desktop-toast')!.textContent = afterClick;
  });
  const evaluate = async (expression: string) => vm.runInNewContext(expression, {
    document, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
  });
  return { evaluate, clicks: () => clicks };
}

test('image-text save clicks an exact draft control and requires a fresh confirmation', async () => {
  const success = editor('<button>保存为草稿</button>', '保存成功');
  await saveDraftWithToast(success.evaluate, { allowUnscoped: true, sleep: async () => {} });
  assert.equal(success.clicks(), 1);

  for (const [state, error, clicks] of [
    [editor('<button>发表</button>'), /draft save button/i, 0],
    [editor('<button>保存为草稿</button>', '保存失败'), /draft save failed/i, 1],
    [editor('<button>保存为草稿</button>', '草稿未保存成功'), /draft save failed/i, 1],
    [editor('<button>保存为草稿</button>'), /result is unknown/i, 1],
    [editor('<button>保存为草稿</button>', undefined, '保存成功'), /stale/i, 0],
  ] as const) {
    await assert.rejects(saveDraftWithToast(state.evaluate, { allowUnscoped: true, sleep: async () => {} }), error);
    assert.equal(state.clicks(), clicks);
  }
});
