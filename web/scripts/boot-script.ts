/**
 * Builds src/boot/index.ts into one small classic script with a hash in its name, and names it twice in the page:
 * first of all, and again at the very end. The browser asks for all the page's scripts at once, so what loses the
 * app's can lose this one too; the second tag makes the browser ask again.
 * Vite itself joins every script a page names into the app's own, which is the one this has to outlive.
 */
import { fileURLToPath } from 'node:url';
import { build, type Plugin, type Rollup } from 'vite';

export default function bootScript(target: string[]): Plugin {
  let ref = '';
  let file = '';
  return {
    name: 'homewick-boot-script',
    apply: 'build',
    async buildStart() {
      const built = (await build({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        build: {
          target,
          write: false,
          rollupOptions: { input: fileURLToPath(new URL('../src/boot/index.ts', import.meta.url)), output: { format: 'iife' } },
        },
      })) as Rollup.RollupOutput;
      ref = this.emitFile({ type: 'asset', name: 'boot.js', source: built.output[0].code });
    },
    // Before Vite writes the page, in this same step.
    generateBundle: {
      order: 'pre',
      handler() {
        file = this.getFileName(ref);
      },
    },
    transformIndexHtml: {
      order: 'post',
      handler: () => (['head-prepend', 'body'] as const).map((injectTo) => ({ tag: 'script', attrs: { src: `/${file}` }, injectTo })),
    },
  };
}
