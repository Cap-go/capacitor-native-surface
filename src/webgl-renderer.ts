/**
 * Ultra-fast WebGL2 renderer for WebCodecs VideoFrame -> <canvas> / OffscreenCanvas.
 * Supports zero-copy GPU texture upload + stacked RGB/Alpha transparency recombination.
 */
export class WebGLFrameRenderer {
  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private uStackedAlpha: WebGLUniformLocation | null = null;
  private canvas: HTMLCanvasElement | OffscreenCanvas;

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      desynchronized: true,
      powerPreference: 'high-performance',
    }) as WebGL2RenderingContext | null;

    if (gl) {
      this.gl = gl;
      this.initGL(gl);
    } else {
      this.ctx2d = canvas.getContext('2d', {
        alpha: true,
        desynchronized: true,
      }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    }
  }

  private initGL(gl: WebGL2RenderingContext): void {
    const vsSrc = `#version 300 es
      out vec2 v_uv;
      void main() {
        vec2 pos[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
        vec2 p = pos[gl_VertexID];
        v_uv = vec2((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
        gl_Position = vec4(p, 0.0, 1.0);
      }
    `;

    const fsSrc = `#version 300 es
      precision mediump float;
      in vec2 v_uv;
      uniform sampler2D u_tex;
      uniform float u_stackedAlpha;
      out vec4 fragColor;
      void main() {
        if (u_stackedAlpha > 0.5) {
          vec3 rgb = texture(u_tex, vec2(v_uv.x, v_uv.y * 0.5)).rgb;
          float a = texture(u_tex, vec2(v_uv.x, 0.5 + v_uv.y * 0.5)).r;
          fragColor = vec4(rgb * a, a);
        } else {
          fragColor = texture(u_tex, v_uv);
        }
      }
    `;

    const vs = this.compile(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = this.compile(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`WebGL2 link error: ${gl.getProgramInfoLog(prog)}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.program = prog;
    this.texture = tex;
    this.uStackedAlpha = gl.getUniformLocation(prog, 'u_stackedAlpha');
  }

  private compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(`WebGL2 shader error: ${gl.getShaderInfoLog(shader)}`);
    }
    return shader;
  }

  public drawVideoFrame(frame: VideoFrame, displayWidth: number, displayHeight: number, stackedAlpha: boolean): void {
    if (this.canvas.width !== displayWidth || this.canvas.height !== displayHeight) {
      this.canvas.width = displayWidth;
      this.canvas.height = displayHeight;
    }

    if (this.gl && this.program && this.texture) {
      const gl = this.gl;
      gl.viewport(0, 0, displayWidth, displayHeight);
      gl.useProgram(this.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame as unknown as TexImageSource);
      gl.uniform1f(this.uStackedAlpha, stackedAlpha ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else if (this.ctx2d) {
      this.ctx2d.clearRect(0, 0, displayWidth, displayHeight);
      if (stackedAlpha) {
        this.ctx2d.drawImage(
          frame as unknown as CanvasImageSource,
          0,
          0,
          frame.displayWidth,
          frame.displayHeight / 2,
          0,
          0,
          displayWidth,
          displayHeight,
        );
      } else {
        this.ctx2d.drawImage(frame as unknown as CanvasImageSource, 0, 0, displayWidth, displayHeight);
      }
    }
  }

  public destroy(): void {
    if (this.gl) {
      if (this.texture) this.gl.deleteTexture(this.texture);
      if (this.program) this.gl.deleteProgram(this.program);
      this.texture = null;
      this.program = null;
      this.gl = null;
    }
    this.ctx2d = null;
  }
}
