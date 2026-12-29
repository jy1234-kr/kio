// Real WebGL implementation of SoftbearStudios/kiomet client/src/shaders/background.frag & background.vert

import { GRID_SIZE, TOWER_CONVERSION, towerWorldPos, towerXYFromId } from './types';

const VERT_SRC = `
attribute vec2 aPosition;
varying vec2 vScreenUv;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
  vScreenUv = aPosition * 0.5 + 0.5;
}
`;

// Ported directly from SoftbearStudios/kiomet client/src/shaders/background.frag
const FRAG_SRC = `
precision highp float;

varying vec2 vScreenUv;

uniform sampler2D uTowers;
uniform vec2 uResolution;
uniform vec2 uCamPos;
uniform float uZoom;
uniform float uGridSize;
uniform float uCellSize;

// Morgan McGuire @morgan3d precision-adjusted hash/noise
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.13);
  p3 += dot(p3, p3.yzx + 3.333);
  return fract((p3.x + p3.y) * p3.z);
}

float noise(vec2 x) {
  vec2 i = floor(x);
  vec2 f = x - i;
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
}

float quantize(float v, float steps, float border) {
  float x = v * steps;
  float a = floor(x);
  float b = ceil(x);
  float c = smoothstep(b - border, b, x);
  return mix(a, b, c) * (1.0 / steps);
}

vec3 shieldColor(vec3 color, float id, float f) {
  bool is_some = id > (0.5 / 255.0);
  bool is_self = id < (1.5 / 255.0);
  bool is_ally = id < (127.5 / 255.0);
  vec3 c = (is_self ? vec3(0.45, 0.73, 1.0) : is_ally ? vec3(0.53, 0.27, 0.99) : vec3(0.75, 0.22, 0.17)) * float(is_some);
  float b = smoothstep(-0.14, 0.02, -f) * float(is_some);
  return mix(color + c * 0.14, c * 0.85 + 0.15, b);
}

void main() {
  // Convert screen uv -> world coordinates (Y down to match Canvas 2D)
  vec2 px = vec2(vScreenUv.x, 1.0 - vScreenUv.y) * uResolution;
  vec2 worldPos = (px - uResolution * 0.5) / uZoom + uCamPos;
  vec2 vCell = worldPos / uCellSize;

  float uDerivative = 1.0 / (uZoom * uCellSize);
  vec3 midnight = vec3(0.173, 0.243, 0.314);
  float falloff = smoothstep(-0.2, -0.05, -uDerivative);
  vec3 color = midnight * 0.8 + quantize(noise(vCell), 5.0, 0.05) * 0.04 * falloff;

  vec2 towerID = floor(vCell);
  vec2 cellFract = vCell - towerID;
  float invGrid = 1.0 / uGridSize;

  // Outside world bounds — seamless ocean fade into midnight horizon
  if (vCell.x < 0.0 || vCell.y < 0.0 || vCell.x > uGridSize || vCell.y > uGridSize) {
    float dx = max(0.0, max(-vCell.x, vCell.x - uGridSize));
    float dy = max(0.0, max(-vCell.y, vCell.y - uGridSize));
    float borderFade = exp(-length(vec2(dx, dy)) * 0.25);
    gl_FragColor = vec4(mix(midnight * 0.56, midnight * 0.78, borderFade), 1.0);
    return;
  }

  float da[9];
  float ida[9];
  float num = 0.0;
  float denom = 0.0;

  for (int ix = -1; ix <= 1; ix++) {
    for (int iy = -1; iy <= 1; iy++) {
      int index = (ix + 1) * 3 + (iy + 1);
      vec2 offset = vec2(float(ix), float(iy));
      vec2 nid = towerID + offset;
      vec2 clamped = clamp(nid, vec2(0.0), vec2(uGridSize - 1.0));
      vec2 uv = (clamped + 0.5) * invGrid;
      vec4 v = texture2D(uTowers, uv);
      vec2 delta = offset + v.xy - cellFract;
      float d = dot(delta, delta);
      float inBounds = float(nid.x >= 0.0 && nid.y >= 0.0 && nid.x < uGridSize && nid.y < uGridSize);
      float weight = max(1.0 - d, 0.004);
      weight *= weight;
      num += v.w * inBounds * weight;
      denom += weight;
      da[index] = inBounds > 0.5 ? d : 99.0;
      ida[index] = inBounds > 0.5 ? v.z : 0.0;
    }
  }

  // Exact 25-CAS sorting network from SoftbearStudios/kiomet background.frag
  float x;
  #define C(a, b) if (da[a] > da[b]) { x = da[a]; da[a] = da[b]; da[b] = x; x = ida[a]; ida[a] = ida[b]; ida[b] = x; }
  C(0,1) C(3,4) C(6,7)
  C(1,2) C(4,5) C(7,8)
  C(0,1) C(3,4) C(6,7) C(2,5)
  C(0,3) C(1,4) C(5,8)
  C(3,6) C(4,7) C(2,5)
  C(0,3) C(1,4) C(5,7) C(2,6)
  C(1,3) C(4,6)
  C(2,4) C(5,6)
  C(2,3)

  float visibility = num / max(denom, 0.0001);
  float e = 0.0;
  float f = 1.0;
  float sqrt0 = sqrt(da[0]);
  // 5 closest to support equidistant pentagon borders
  for (int i = 1; i < 5; i++) {
    e = (1.0 - e) * float(abs(ida[0] - ida[i]) > (0.5 / 255.0));
    float v = mix(1.0, sqrt(da[i]) - sqrt0, e);
    f = min(v, f);
  }

  vec3 shield1 = shieldColor(color, ida[0], f);
  vec3 shield2 = shieldColor(color, ida[1], f);
  float df = max(uDerivative * 0.35, 0.004);
  vec3 shield = mix(shield2, shield1, smoothstep(-df, df, f));
  color = mix(color * 0.8, shield, visibility);

  gl_FragColor = vec4(color, 1.0);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('Kiomet shader compile warning:', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export class KiometBackgroundShader {
  public readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private texData: Uint8Array;
  private uniforms: {
    uTowers: WebGLUniformLocation | null;
    uResolution: WebGLUniformLocation | null;
    uCamPos: WebGLUniformLocation | null;
    uZoom: WebGLUniformLocation | null;
    uGridSize: WebGLUniformLocation | null;
    uCellSize: WebGLUniformLocation | null;
  } | null = null;

  public readonly supported: boolean = false;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.texData = new Uint8Array(GRID_SIZE * GRID_SIZE * 4);

    // Pre-fill deterministic fractional tower offsets inside each grid cell
    for (let id = 0; id < GRID_SIZE * GRID_SIZE; id++) {
      const [gx, gy] = towerXYFromId(id);
      const [wx, wy] = towerWorldPos(id);
      const fx = Math.max(0, Math.min(255, Math.round(((wx - gx * TOWER_CONVERSION) / TOWER_CONVERSION) * 255)));
      const fy = Math.max(0, Math.min(255, Math.round(((wy - gy * TOWER_CONVERSION) / TOWER_CONVERSION) * 255)));
      this.texData[id * 4 + 0] = fx;
      this.texData[id * 4 + 1] = fy;
      this.texData[id * 4 + 2] = 0;
      this.texData[id * 4 + 3] = 255;
    }

    const gl = this.canvas.getContext('webgl', { antialias: false, alpha: false, depth: false });
    if (!gl) return;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('Kiomet shader link warning:', gl.getProgramInfoLog(prog));
      return;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const posLoc = gl.getAttribLocation(prog, 'aPosition');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      GRID_SIZE,
      GRID_SIZE,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.texData
    );

    this.gl = gl;
    this.program = prog;
    this.texture = tex;
    this.uniforms = {
      uTowers: gl.getUniformLocation(prog, 'uTowers'),
      uResolution: gl.getUniformLocation(prog, 'uResolution'),
      uCamPos: gl.getUniformLocation(prog, 'uCamPos'),
      uZoom: gl.getUniformLocation(prog, 'uZoom'),
      uGridSize: gl.getUniformLocation(prog, 'uGridSize'),
      uCellSize: gl.getUniformLocation(prog, 'uCellSize'),
    };
    this.supported = true;
  }

  public updateTexture(teamCodes: Uint8Array, visibility: Float32Array): void {
    if (!this.gl || !this.texture) return;
    for (let id = 0; id < GRID_SIZE * GRID_SIZE; id++) {
      this.texData[id * 4 + 2] = teamCodes[id];
      this.texData[id * 4 + 3] = Math.max(0, Math.min(255, Math.round(visibility[id] * 255)));
    }
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.texture);
    this.gl.texSubImage2D(
      this.gl.TEXTURE_2D,
      0,
      0,
      0,
      GRID_SIZE,
      GRID_SIZE,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      this.texData
    );
  }

  public render(width: number, height: number, camX: number, camY: number, zoom: number): boolean {
    if (!this.supported || !this.gl || !this.program || !this.uniforms || !this.texture) {
      return false;
    }
    const gl = this.gl;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.uniforms.uTowers, 0);
    gl.uniform2f(this.uniforms.uResolution, width, height);
    gl.uniform2f(this.uniforms.uCamPos, camX, camY);
    gl.uniform1f(this.uniforms.uZoom, zoom);
    gl.uniform1f(this.uniforms.uGridSize, GRID_SIZE);
    gl.uniform1f(this.uniforms.uCellSize, TOWER_CONVERSION);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return true;
  }
}
