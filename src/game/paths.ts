// Exact vector paths ported from client/src/path.rs
// Coordinates normalized to [-0.5, 0.5] with +Y up (flipped to +Y down for Canvas/SVG via helper)

import { TowerType, UnitType } from './types';

function pt(x: number, y: number): [number, number] {
  return [x - 0.5, -(y - 0.5)];
}

function offsetPt(scale: number, ox: number, oy: number) {
  return (x: number, y: number): [number, number] =>
    pt((x - 0.5) * scale + 0.5 + ox, (y - 0.5) * scale + 0.5 + oy);
}

function f(n: number): string {
  return Number(n.toFixed(4)).toString();
}

function m(p: [number, number]): string {
  return `M${f(p[0])} ${f(p[1])}`;
}
function l(p: [number, number]): string {
  return `L${f(p[0])} ${f(p[1])}`;
}
function q(c: [number, number], p: [number, number]): string {
  return `Q${f(c[0])} ${f(c[1])} ${f(p[0])} ${f(p[1])}`;
}
function c(c1: [number, number], c2: [number, number], p: [number, number]): string {
  return `C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p[0])} ${f(p[1])}`;
}

function circleD(cx: number, cy: number, r: number): string {
  return `M${f(cx - r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx + r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx - r)} ${f(cy)}Z`;
}

function rectD(cx: number, cy: number, w: number, h: number): string {
  const x0 = cx - w / 2;
  const y0 = cy - h / 2;
  return `M${f(x0)} ${f(y0)}H${f(x0 + w)}V${f(y0 + h)}H${f(x0)}Z`;
}

function airstrip(width: number): string {
  let d = rectD(0, 0, 1.0, width);
  const count = 5;
  for (let i = 0; i <= count; i++) {
    const p = pt((i + 1) / (count + 2), 0.5);
    d += rectD(p[0], p[1], 0.5 / (count + 2), 0.025);
  }
  return d;
}

const F3 = 0.8 / 3.0;

export const TOWER_SVG_PATHS: Record<TowerType, string> = {
  Airfield: airstrip(0.4),
  Runway: airstrip(0.25),
  Armory: [
    m(pt(0.1, 0.2)),
    l(pt(0.1, 0.6)),
    q(pt(0.5, 0.8), pt(0.9, 0.6)),
    l(pt(0.9, 0.2)),
    l(pt(0.6, 0.2)),
    l(pt(0.6, 0.4)),
    l(pt(0.4, 0.4)),
    l(pt(0.4, 0.2)),
    'Z',
  ].join(' '),
  Artillery: (() => {
    const p = offsetPt(1.4, -0.08, 0);
    return [
      m(p(0.25, 0.35)),
      l(p(0.35, 0.4)),
      l(p(0.4, 0.55)),
      l(p(0.3, 0.525)),
      l(p(0.275, 0.6)),
      l(p(0.575, 0.7)),
      l(p(0.6, 0.625)),
      l(p(0.475, 0.575)),
      q(p(0.625, 0.55), p(0.75, 0.35)),
      'Z',
      m(p(0.5925, 0.6625)),
      l(p(0.8625, 0.75)),
    ].join(' ');
  })(),
  Barracks: [
    m(pt(0.1, 0.3)),
    l(pt(0.1, 0.5)),
    c(pt(0.1, 0.75), pt(0.1 + F3, 0.75), pt(0.1 + F3, 0.5)),
    c(pt(0.1 + F3, 0.75), pt(0.1 + F3 * 2, 0.75), pt(0.1 + F3 * 2, 0.5)),
    c(pt(0.1 + F3 * 2, 0.75), pt(0.9, 0.75), pt(0.9, 0.5)),
    l(pt(0.9, 0.3)),
    'Z',
  ].join(' '),
  Bunker: [
    m(pt(0.1, 0.3)),
    q(pt(0.5, 0.9), pt(0.9, 0.3)),
    l(pt(0.6, 0.3)),
    q(pt(0.5, 0.5), pt(0.4, 0.3)),
    'Z',
  ].join(' '),
  Centrifuge: [
    m(pt(0.2, 0.2)),
    l(pt(0.2, 0.3)),
    l(pt(0.3, 0.4)),
    l(pt(0.3, 0.8)),
    l(pt(0.4, 0.8)),
    l(pt(0.4, 0.9)),
    l(pt(0.6, 0.9)),
    l(pt(0.6, 0.8)),
    l(pt(0.7, 0.8)),
    l(pt(0.7, 0.4)),
    l(pt(0.8, 0.3)),
    l(pt(0.8, 0.2)),
    'Z',
  ].join(' '),
  City: [
    m(pt(0.1, 0.1)),
    l(pt(0.1, 0.2)),
    l(pt(0.2, 0.2)),
    l(pt(0.2, 0.7)),
    l(pt(0.5, 0.8)),
    l(pt(0.5, 0.6)),
    l(pt(0.8, 0.6)),
    l(pt(0.8, 0.2)),
    l(pt(0.9, 0.2)),
    l(pt(0.9, 0.1)),
    'Z',
  ].join(' '),
  Cliff: [
    m(pt(0.1, 0.2)),
    l(pt(0.1, 0.6)),
    l(pt(0.2, 0.6)),
    l(pt(0.4, 0.55)),
    l(pt(0.6, 0.65)),
    l(pt(0.8, 0.6)),
    l(pt(0.9, 0.6)),
    l(pt(0.9, 0.2)),
    'Z',
  ].join(' '),
  Ews: [
    m(pt(0.2, 0.2)),
    l(pt(0.2, 0.4)),
    l(pt(0.4, 0.4)),
    l(pt(0.3, 0.5)),
    l(pt(0.3, 0.7)),
    l(pt(0.4, 0.8)),
    l(pt(0.6, 0.8)),
    l(pt(0.7, 0.7)),
    l(pt(0.7, 0.5)),
    l(pt(0.6, 0.4)),
    l(pt(0.8, 0.4)),
    l(pt(0.8, 0.2)),
    'Z',
  ].join(' '),
  Factory: [
    m(pt(0.1, 0.3)),
    l(pt(0.1, 0.54)),
    l(pt(0.1 + F3, 0.7)),
    l(pt(0.1 + F3, 0.55)),
    l(pt(0.1 + F3 * 2, 0.7)),
    l(pt(0.1 + F3 * 2, 0.55)),
    l(pt(0.9, 0.7)),
    l(pt(0.9, 0.3)),
    'Z',
  ].join(' '),
  Generator: [
    m(pt(0.1, 0.2)),
    l(pt(0.1, 0.85)),
    l(pt(0.2, 0.85)),
    l(pt(0.2, 0.4)),
    l(pt(0.3, 0.4)),
    l(pt(0.3, 0.85)),
    l(pt(0.4, 0.85)),
    l(pt(0.4, 0.4)),
    l(pt(0.5, 0.4)),
    l(pt(0.5, 0.6)),
    l(pt(0.9, 0.6)),
    l(pt(0.9, 0.2)),
    'Z',
  ].join(' '),
  Headquarters: [
    m(pt(0.1, 0.3)),
    l(pt(0.1, 0.5)),
    l(pt(0.3, 0.5)),
    l(pt(0.3, 0.7)),
    l(pt(0.7, 0.7)),
    l(pt(0.7, 0.5)),
    l(pt(0.9, 0.5)),
    l(pt(0.9, 0.3)),
    'Z',
  ].join(' '),
  Helipad: [
    m(pt(0.2, 0.4)),
    l(pt(0.2, 0.6)),
    q(pt(0.2, 0.8), pt(0.4, 0.8)),
    l(pt(0.6, 0.8)),
    q(pt(0.8, 0.8), pt(0.8, 0.6)),
    l(pt(0.8, 0.4)),
    q(pt(0.8, 0.2), pt(0.6, 0.2)),
    l(pt(0.4, 0.2)),
    q(pt(0.2, 0.2), pt(0.2, 0.4)),
    'Z',
    m(pt(0.35, 0.3)),
    l(pt(0.35, 0.7)),
    l(pt(0.45, 0.7)),
    l(pt(0.45, 0.55)),
    l(pt(0.55, 0.55)),
    l(pt(0.55, 0.7)),
    l(pt(0.65, 0.7)),
    l(pt(0.65, 0.3)),
    l(pt(0.55, 0.3)),
    l(pt(0.55, 0.45)),
    l(pt(0.45, 0.45)),
    l(pt(0.45, 0.3)),
    'Z',
  ].join(' '),
  Launcher: [
    m(pt(0.1, 0.1)),
    l(pt(0.1, 0.2)),
    l(pt(0.35, 0.2)),
    l(pt(0.35, 0.35)),
    l(pt(0.25, 0.25)),
    l(pt(0.225, 0.275)),
    l(pt(0.2, 0.275)),
    l(pt(0.125, 0.35)),
    l(pt(0.125, 0.375)),
    l(pt(0.1, 0.4)),
    l(pt(0.6, 0.9)),
    l(pt(0.625, 0.875)),
    q(pt(0.85, 1.0), pt(0.725, 0.775)),
    l(pt(0.75, 0.75)),
    l(pt(0.575, 0.575)),
    l(pt(0.75, 0.2)),
    l(pt(0.9, 0.2)),
    l(pt(0.9, 0.1)),
    'Z',
    m(pt(0.45, 0.25)),
    l(pt(0.625, 0.25)),
    l(pt(0.5, 0.5)),
    l(pt(0.45, 0.45)),
    'Z',
  ].join(' '),
  Mine: [
    m(pt(0.1, 0.2)),
    l(pt(0.4, 0.6)),
    l(pt(0.5, 0.5)),
    l(pt(0.7, 0.7)),
    l(pt(0.9, 0.2)),
    l(pt(0.6, 0.2)),
    l(pt(0.6, 0.3)),
    q(pt(0.5, 0.4), pt(0.4, 0.3)),
    l(pt(0.4, 0.2)),
    'Z',
  ].join(' '),
  Projector: [
    m(pt(0.25, 0.15)),
    l(pt(0.25, 0.3)),
    l(pt(0.35, 0.4)),
    l(pt(0.35, 0.45)),
    q(pt(0.3, 0.5), pt(0.3, 0.6)),
    q(pt(0.3, 0.8), pt(0.5, 0.8)),
    q(pt(0.7, 0.8), pt(0.7, 0.6)),
    q(pt(0.7, 0.5), pt(0.65, 0.45)),
    l(pt(0.65, 0.4)),
    l(pt(0.75, 0.3)),
    l(pt(0.75, 0.15)),
    'Z',
    m(pt(0.45, 0.35)),
    l(pt(0.55, 0.35)),
    l(pt(0.55, 0.5)),
    l(pt(0.45, 0.5)),
    'Z',
  ].join(' '),
  Quarry: [
    m(pt(0.1, 0.2)),
    l(pt(0.1, 0.6)),
    l(pt(0.2, 0.6)),
    l(pt(0.3, 0.4)),
    l(pt(0.4, 0.4)),
    l(pt(0.5, 0.3)),
    l(pt(0.6, 0.3)),
    l(pt(0.8, 0.6)),
    l(pt(0.9, 0.6)),
    l(pt(0.9, 0.2)),
    'Z',
  ].join(' '),
  Radar: [
    m(pt(0.1, 0.2)),
    l(pt(0.1, 0.3)),
    l(pt(0.3, 0.3)),
    l(pt(0.5, 0.6)),
    q(pt(0.4, 0.8), pt(0.4, 0.9)),
    l(pt(0.9, 0.4)),
    q(pt(0.8, 0.4), pt(0.6, 0.5)),
    l(pt(0.7, 0.3)),
    l(pt(0.9, 0.3)),
    l(pt(0.9, 0.2)),
    'Z',
  ].join(' '),
  Rampart: [
    m(pt(0.1, 0.2)),
    l(pt(0.1, 0.65)),
    l(pt(0.2, 0.65)),
    l(pt(0.2, 0.6)),
    l(pt(0.3, 0.6)),
    l(pt(0.3, 0.65)),
    l(pt(0.4, 0.65)),
    l(pt(0.4, 0.6)),
    l(pt(0.5, 0.6)),
    l(pt(0.5, 0.65)),
    l(pt(0.6, 0.65)),
    l(pt(0.6, 0.6)),
    l(pt(0.7, 0.6)),
    l(pt(0.7, 0.7)),
    l(pt(0.8, 0.75)),
    l(pt(0.9, 0.7)),
    l(pt(0.9, 0.2)),
    'Z',
  ].join(' '),
  Reactor: [
    m(pt(0.1, 0.1)),
    l(pt(0.1, 0.3)),
    l(pt(0.2, 0.3)),
    q(pt(0.35, 0.6), pt(0.2, 0.9)),
    l(pt(0.8, 0.9)),
    q(pt(0.65, 0.6), pt(0.8, 0.3)),
    l(pt(0.9, 0.3)),
    l(pt(0.9, 0.1)),
    'Z',
  ].join(' '),
  Refinery: [
    m(pt(0.1, 0.2)),
    l(pt(0.1, 0.3)),
    l(pt(0.2, 0.3)),
    l(pt(0.2, 0.5)),
    l(pt(0.175, 0.5)),
    l(pt(0.175, 0.55)),
    l(pt(0.2, 0.55)),
    l(pt(0.2, 0.65)),
    q(pt(0.3, 0.7), pt(0.4, 0.65)),
    l(pt(0.4, 0.55)),
    l(pt(0.425, 0.55)),
    l(pt(0.425, 0.5)),
    l(pt(0.4, 0.5)),
    l(pt(0.4, 0.4)),
    l(pt(0.6, 0.4)),
    l(pt(0.6, 0.45)),
    l(pt(0.7, 0.75)),
    l(pt(0.8, 0.45)),
    l(pt(0.8, 0.3)),
    l(pt(0.9, 0.3)),
    l(pt(0.9, 0.2)),
    'Z',
  ].join(' '),
  Rocket: [
    m(pt(0.1, 0.1)),
    l(pt(0.1, 0.3)),
    l(pt(0.2, 0.3)),
    l(pt(0.2, 0.75)),
    l(pt(0.25, 0.9)),
    l(pt(0.3, 0.9)),
    l(pt(0.3, 0.75)),
    l(pt(0.35, 0.75)),
    l(pt(0.35, 0.725)),
    l(pt(0.45, 0.725)),
    l(pt(0.45, 0.75)),
    c(pt(0.45, 0.9), pt(0.55, 0.9), pt(0.55, 0.75)),
    l(pt(0.55, 0.5)),
    l(pt(0.6, 0.4)),
    l(pt(0.6, 0.35)),
    l(pt(0.55, 0.375)),
    l(pt(0.55, 0.35)),
    l(pt(0.525, 0.35)),
    l(pt(0.55, 0.3)),
    l(pt(0.7, 0.3)),
    l(pt(0.8, 0.2)),
    l(pt(0.9, 0.2)),
    l(pt(0.9, 0.1)),
    'Z',
    m(pt(0.3, 0.3)),
    l(pt(0.45, 0.3)),
    l(pt(0.475, 0.35)),
    l(pt(0.45, 0.35)),
    l(pt(0.45, 0.375)),
    l(pt(0.4, 0.35)),
    l(pt(0.4, 0.4)),
    l(pt(0.45, 0.5)),
    l(pt(0.45, 0.675)),
    l(pt(0.35, 0.675)),
    l(pt(0.35, 0.65)),
    l(pt(0.3, 0.65)),
    'Z',
  ].join(' '),
  Satellite: [
    m(pt(0.3, 0.2)),
    l(pt(0.35, 0.45)),
    q(pt(0.2, 0.5), pt(0.1, 0.6)),
    l(pt(0.1, 0.65)),
    q(pt(0.25, 0.55), pt(0.45, 0.55)),
    l(pt(0.5, 0.8)),
    l(pt(0.55, 0.55)),
    q(pt(0.75, 0.55), pt(0.9, 0.65)),
    l(pt(0.9, 0.6)),
    q(pt(0.8, 0.5), pt(0.65, 0.45)),
    l(pt(0.7, 0.2)),
    'Z',
  ].join(' '),
  Silo: [
    m(pt(0.2, 0.4)),
    l(pt(0.25, 0.6)),
    l(pt(0.3, 0.6)),
    q(pt(0.5, 0.45), pt(0.7, 0.6)),
    l(pt(0.75, 0.6)),
    l(pt(0.8, 0.4)),
    'Z',
  ].join(' '),
  Town: [
    m(pt(0.1, 0.3)),
    l(pt(0.1, 0.4)),
    l(pt(0.2, 0.4)),
    l(pt(0.2, 0.6)),
    l(pt(0.3, 0.7)),
    l(pt(0.4, 0.6)),
    l(pt(0.4, 0.4)),
    l(pt(0.6, 0.4)),
    l(pt(0.6, 0.7)),
    l(pt(0.8, 0.6)),
    l(pt(0.8, 0.4)),
    l(pt(0.9, 0.4)),
    l(pt(0.9, 0.3)),
    'Z',
  ].join(' '),
  Village: [
    m(pt(0.1, 0.3)),
    l(pt(0.1, 0.4)),
    l(pt(0.2, 0.4)),
    l(pt(0.2, 0.5)),
    l(pt(0.3, 0.6)),
    l(pt(0.4, 0.5)),
    l(pt(0.4, 0.4)),
    l(pt(0.5, 0.4)),
    l(pt(0.5, 0.5)),
    l(pt(0.7, 0.5)),
    l(pt(0.7, 0.4)),
    l(pt(0.9, 0.4)),
    l(pt(0.9, 0.3)),
    'Z',
  ].join(' '),
};

export const UNIT_SVG_PATHS: Record<UnitType, string> = {
  Shield: circleD(0, 0, 0.38),
  Soldier: [
    m(pt(0.4, 0.1)),
    l(pt(0.4, 0.5)),
    q(pt(0.5, 0.55), pt(0.6, 0.45)),
    l(pt(0.6, 0.1)),
    'Z',
    circleD(pt(0.5, 0.7)[0], pt(0.5, 0.7)[1], 0.1),
  ].join(' '),
  Tank: [
    m(pt(0.1, 0.4)),
    l(pt(0.2, 0.55)),
    l(pt(0.3, 0.55)),
    l(pt(0.35, 0.7)),
    l(pt(0.55, 0.7)),
    l(pt(0.6, 0.55)),
    l(pt(0.8, 0.55)),
    l(pt(0.9, 0.4)),
    l(pt(0.8, 0.3)),
    l(pt(0.2, 0.3)),
    'Z',
    m(pt(0.575, 0.625)),
    l(pt(0.775, 0.675)),
  ].join(' '),
  Fighter: [
    m(pt(0.35, 0.1)),
    l(pt(0.4, 0.25)),
    l(pt(0.2, 0.3)),
    l(pt(0.2, 0.4)),
    l(pt(0.4, 0.5)),
    l(pt(0.4, 0.6)),
    l(pt(0.45, 0.65)),
    l(pt(0.5, 0.9)),
    l(pt(0.55, 0.65)),
    l(pt(0.6, 0.6)),
    l(pt(0.6, 0.5)),
    l(pt(0.8, 0.4)),
    l(pt(0.8, 0.3)),
    l(pt(0.6, 0.25)),
    l(pt(0.65, 0.1)),
    l(pt(0.5, 0.2)),
    'Z',
  ].join(' '),
  Bomber: [
    m(pt(0.1, 0.3)),
    l(pt(0.5, 0.8)),
    l(pt(0.9, 0.3)),
    l(pt(0.8, 0.2)),
    l(pt(0.7, 0.3)),
    l(pt(0.5, 0.2)),
    l(pt(0.3, 0.3)),
    l(pt(0.2, 0.2)),
    'Z',
  ].join(' '),
  Chopper: [
    m(pt(0.5, 0.9)),
    q(pt(0.65, 0.9), pt(0.65, 0.75)),
    l(pt(0.65, 0.5)),
    q(pt(0.65, 0.45), pt(0.55, 0.35)),
    l(pt(0.55, 0.15)),
    l(pt(0.65, 0.125)),
    l(pt(0.65, 0.1)),
    l(pt(0.35, 0.1)),
    l(pt(0.35, 0.125)),
    l(pt(0.45, 0.15)),
    l(pt(0.45, 0.35)),
    q(pt(0.35, 0.45), pt(0.35, 0.5)),
    l(pt(0.35, 0.75)),
    q(pt(0.35, 0.9), pt(0.5, 0.9)),
    'Z',
  ].join(' '),
  Emp: (() => {
    const p = offsetPt(1.3, 0, 0.05);
    return [
      m(p(0.4, 0.2)),
      l(p(0.4, 0.25)),
      l(p(0.3, 0.25)),
      l(p(0.4, 0.5)),
      l(p(0.4, 0.6)),
      c(p(0.4, 0.8), p(0.6, 0.8), p(0.6, 0.6)),
      l(p(0.6, 0.5)),
      l(p(0.7, 0.25)),
      l(p(0.6, 0.25)),
      l(p(0.6, 0.2)),
      l(p(0.525, 0.2)),
      l(p(0.55, 0.15)),
      l(p(0.45, 0.15)),
      l(p(0.475, 0.2)),
      'Z',
    ].join(' ');
  })(),
  Ruler: [
    m(pt(0.25, 0.2)),
    l(pt(0.1, 0.8)),
    l(pt(0.35, 0.6)),
    l(pt(0.5, 0.85)),
    l(pt(0.65, 0.6)),
    l(pt(0.9, 0.8)),
    l(pt(0.75, 0.2)),
    'Z',
    circleD(pt(0.125, 0.775)[0], pt(0.125, 0.775)[1], 0.05),
    circleD(pt(0.5, 0.85)[0], pt(0.5, 0.85)[1], 0.05),
    circleD(pt(0.875, 0.775)[0], pt(0.875, 0.775)[1], 0.05),
  ].join(' '),
  Nuke: [
    m(pt(0.3, 0.1)),
    l(pt(0.3, 0.3)),
    l(pt(0.4, 0.4)),
    l(pt(0.3, 0.5)),
    l(pt(0.3, 0.7)),
    l(pt(0.5, 0.9)),
    l(pt(0.7, 0.7)),
    l(pt(0.7, 0.5)),
    l(pt(0.6, 0.4)),
    l(pt(0.7, 0.3)),
    l(pt(0.7, 0.1)),
    l(pt(0.6, 0.2)),
    l(pt(0.4, 0.2)),
    'Z',
  ].join(' '),
  Shell: [
    m(pt(0.35, 0.45)),
    l(pt(0.5, 0.85)),
    l(pt(0.65, 0.45)),
    l(pt(0.65, 0.2)),
    q(pt(0.5, 0.1), pt(0.35, 0.2)),
    'Z',
  ].join(' '),
};

export const EXTRA_SVG_PATHS = {
  target: [
    circleD(0, 0, 0.4),
    m(pt(0.0, 0.5)),
    l(pt(0.2, 0.5)),
    m(pt(0.8, 0.5)),
    l(pt(1.0, 0.5)),
    m(pt(0.5, 0.0)),
    l(pt(0.5, 0.2)),
    m(pt(0.5, 0.8)),
    l(pt(0.5, 1.0)),
  ].join(' '),
  marker: [
    m(pt(0.2, 0.8)),
    l(pt(0.5, 0.7)),
    l(pt(0.8, 0.8)),
    l(pt(0.5, 0.15)),
    'Z',
  ].join(' '),
  blades: (() => {
    const cx = 0;
    const cy = -0.1;
    const t = 0.025;
    const o = 0.25;
    return [
      `M${f(cx)} ${f(cy - t)}`,
      `L${f(cx + o)} ${f(cy - o - t)}`,
      `L${f(cx + o + t)} ${f(cy - o)}`,
      `L${f(cx + t)} ${f(cy)}`,
      `L${f(cx + o + t)} ${f(cy + o)}`,
      `L${f(cx + o)} ${f(cy + o + t)}`,
      `L${f(cx)} ${f(cy + t)}`,
      `L${f(cx - o)} ${f(cy + o + t)}`,
      `L${f(cx - o - t)} ${f(cy + o)}`,
      `L${f(cx - t)} ${f(cy)}`,
      `L${f(cx - o - t)} ${f(cy - o)}`,
      `L${f(cx - o)} ${f(cy - o - t)}`,
      'Z',
    ].join(' ');
  })(),
  requestAlliance: (() => {
    const p = offsetPt(1.3, 0, 0.085);
    return [
      m(p(0.1, 0.3)),
      l(p(0.2, 0.4)),
      l(p(0.25, 0.55)),
      l(p(0.3, 0.6)),
      l(p(0.3, 0.65)),
      l(p(0.35, 0.65)),
      l(p(0.4, 0.6)),
      l(p(0.35, 0.65)),
      l(p(0.35, 0.7)),
      l(p(0.4, 0.7)),
      l(p(0.45, 0.65)),
      l(p(0.4, 0.7)),
      l(p(0.4, 0.75)),
      l(p(0.45, 0.75)),
      l(p(0.5, 0.7)),
      l(p(0.55, 0.75)),
      l(p(0.6, 0.75)),
      l(p(0.6, 0.7)),
      l(p(0.65, 0.7)),
      l(p(0.65, 0.65)),
      l(p(0.7, 0.65)),
      l(p(0.7, 0.6)),
      l(p(0.75, 0.55)),
      l(p(0.8, 0.4)),
      l(p(0.9, 0.3)),
      l(p(0.7, 0.1)),
      l(p(0.5, 0.3)),
      l(p(0.3, 0.1)),
      'Z',
    ].join(' ');
  })(),
  breakAlliance: (() => {
    const p = offsetPt(1.2, 0, 0.1);
    return [
      m(p(0.1, 0.1)),
      l(p(0.1, 0.15)),
      l(p(0.2, 0.25)),
      l(p(0.25, 0.2)),
      l(p(0.15, 0.1)),
      'Z',
      m(p(0.2, 0.35)),
      l(p(0.6, 0.75)),
      l(p(0.75, 0.75)),
      l(p(0.75, 0.6)),
      l(p(0.35, 0.2)),
      'Z',
      m(p(0.9, 0.1)),
      l(p(0.9, 0.15)),
      l(p(0.8, 0.25)),
      l(p(0.75, 0.2)),
      l(p(0.85, 0.1)),
      'Z',
      m(p(0.8, 0.35)),
      l(p(0.4, 0.75)),
      l(p(0.25, 0.75)),
      l(p(0.25, 0.6)),
      l(p(0.65, 0.2)),
      'Z',
    ].join(' ');
  })(),
};

let cachedTowerPaths: Record<TowerType, Path2D> | null = null;
let cachedUnitPaths: Record<UnitType, Path2D> | null = null;
let cachedExtraPaths: Record<keyof typeof EXTRA_SVG_PATHS, Path2D> | null = null;

export function getTowerPath2D(type: TowerType): Path2D {
  if (!cachedTowerPaths) {
    cachedTowerPaths = {} as Record<TowerType, Path2D>;
    for (const key of Object.keys(TOWER_SVG_PATHS) as TowerType[]) {
      cachedTowerPaths[key] = new Path2D(TOWER_SVG_PATHS[key]);
    }
  }
  return cachedTowerPaths[type];
}

export function getUnitPath2D(unit: UnitType): Path2D {
  if (!cachedUnitPaths) {
    cachedUnitPaths = {} as Record<UnitType, Path2D>;
    for (const key of Object.keys(UNIT_SVG_PATHS) as UnitType[]) {
      cachedUnitPaths[key] = new Path2D(UNIT_SVG_PATHS[key]);
    }
  }
  return cachedUnitPaths[unit];
}

export function getExtraPath2D(key: keyof typeof EXTRA_SVG_PATHS): Path2D {
  if (!cachedExtraPaths) {
    cachedExtraPaths = {} as Record<keyof typeof EXTRA_SVG_PATHS, Path2D>;
    for (const k of Object.keys(EXTRA_SVG_PATHS) as (keyof typeof EXTRA_SVG_PATHS)[]) {
      cachedExtraPaths[k] = new Path2D(EXTRA_SVG_PATHS[k]);
    }
  }
  return cachedExtraPaths[key];
}
