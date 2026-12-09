// What this GPU can render into, tested for real (framebuffer completeness), not inferred from extension names.
// ?nofloat=1 forces the no-float answer so the fallback path can be checked on any machine.
export interface Caps { float32: boolean; half: boolean }

function renderable(gl: WebGL2RenderingContext, internal: number, type: number): boolean {
  const tex = gl.createTexture(), fb = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, 4, 4, 0, gl.RGBA, type, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null);
  gl.deleteFramebuffer(fb); gl.deleteTexture(tex);
  return ok;
}

export function probeCaps(gl: WebGL2RenderingContext): Caps {
  if (new URLSearchParams(location.search).get('nofloat') === '1') return { float32: false, half: false };
  if (new URLSearchParams(location.search).get('nofloat') === 'half') return { float32: false, half: true }; // a half-float-only GPU
  gl.getExtension('EXT_color_buffer_float'); gl.getExtension('EXT_color_buffer_half_float');
  return { float32: renderable(gl, gl.RGBA32F, gl.FLOAT), half: renderable(gl, gl.RGBA16F, gl.HALF_FLOAT) };
}

/** Shown instead of a blank canvas when the page cannot run at all. */
export function fatal(text: string): never {
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:2em;background:#07060a;color:#f3c98a;font:20px/1.5 Georgia,serif;text-align:center;';
  d.textContent = text;
  document.body.appendChild(d);
  throw new Error(text);
}
