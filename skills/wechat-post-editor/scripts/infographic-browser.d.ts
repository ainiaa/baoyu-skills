// baoyu-md ships TypeScript source and loads this optional plugin only in a browser.
// Describe the subset its renderer consumes so the CLI can be checked offline.
declare module '@antv/infographic' {
  export function setFontExtendFactor(value: number): void;
  export function setDefaultFont(value: string): void;
  export class Infographic {
    constructor(options: {
      container: HTMLElement;
      svg: { style: Record<string, string>; background: boolean };
      theme: 'dark' | 'default';
      themeConfig: { colorPrimary?: string; colorBg?: string };
    });
    on(event: 'loaded', callback: (event: { node: SVGSVGElement }) => void): void;
    render(code: string): void;
  }
  export function exportToSVG(node: SVGSVGElement, options: { removeIds: boolean }): Promise<SVGSVGElement>;
}
