import { draftVisibility } from './wechat-draft-save.ts';

export const titleSelector = 'input#title:not([type=hidden]), textarea#title, #title[contenteditable=true], .title-editor__input [contenteditable=true], .title-editor__input[contenteditable=true]';

export const titleFields = `
  const titles = [...document.querySelectorAll(${JSON.stringify(titleSelector)})].filter(${draftVisibility});
  if (titles.length !== 1) throw new Error('Cannot identify one visible draft title');
  const heading = titles[0];
  const readTitle = () => 'value' in heading ? heading.value : heading.textContent;
  const writeTitle = value => {
    if (heading.disabled || heading.readOnly) throw new Error('Title is not editable');
    heading.focus();
    if ('value' in heading) heading.value = value; else heading.textContent = value;
    heading.dispatchEvent(new Event('input', { bubbles: true }));
    heading.dispatchEvent(new Event('change', { bubbles: true }));
  };
`;

export function articleTitleExpression(value?: string): string {
  return `(() => {
    ${titleFields}
    ${value === undefined ? '' : 'writeTitle(' + JSON.stringify(value) + ');'}
    return readTitle();
  })()`;
}
