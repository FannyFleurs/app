import { describe, it, expect } from 'vitest';
import {
  ipPrinterKey,
  mergeIpPrinterDefaults,
  IP_PRINTER_DEFAULTS,
  WIDTH_DOTS_MIN,
  WIDTH_DOTS_MAX,
} from '@/lib/settings/ip-printer';

describe('ipPrinterKey', () => {
  it('portée organisation sans boutique', () => {
    expect(ipPrinterKey()).toBe('ip_printer');
    expect(ipPrinterKey(null)).toBe('ip_printer');
  });
  it('portée boutique', () => {
    expect(ipPrinterKey('abc')).toBe('ip_printer:abc');
  });
});

describe('mergeIpPrinterDefaults', () => {
  it('null -> défauts (désactivée)', () => {
    expect(mergeIpPrinterDefaults(null)).toEqual(IP_PRINTER_DEFAULTS);
  });

  it('nettoie et borne les valeurs', () => {
    expect(mergeIpPrinterDefaults({ enabled: true, host: '  192.168.1.50 ', port: 9100, width_dots: 384 }))
      .toEqual({ enabled: true, host: '192.168.1.50', port: 9100, width_dots: 384 });
  });

  it('port invalide -> 9100', () => {
    expect(mergeIpPrinterDefaults({ port: 0 }).port).toBe(9100);
    expect(mergeIpPrinterDefaults({ port: 70000 }).port).toBe(9100);
    expect(mergeIpPrinterDefaults({ port: 631 }).port).toBe(631);
  });

  /**
   * Retour utilisateur : un curseur plutôt qu'un choix figé (576/512/384),
   * pour s'adapter à la largeur RÉELLE de n'importe quelle imprimante IP —
   * le natif (HelloPosPrinterPlugin, bytesPerRow = (widthDots+7)/8) accepte
   * déjà n'importe quel entier, pas seulement un multiple de 8.
   */
  it('largeur : tout entier dans [WIDTH_DOTS_MIN, WIDTH_DOTS_MAX] est accepté', () => {
    expect(mergeIpPrinterDefaults({ width_dots: 576 }).width_dots).toBe(576);
    expect(mergeIpPrinterDefaults({ width_dots: 384 }).width_dots).toBe(384);
    expect(mergeIpPrinterDefaults({ width_dots: 512 }).width_dots).toBe(512);
    // Valeurs « fines », hors des 3 anciens préréglages.
    expect(mergeIpPrinterDefaults({ width_dots: 450 }).width_dots).toBe(450);
    expect(mergeIpPrinterDefaults({ width_dots: WIDTH_DOTS_MIN }).width_dots).toBe(WIDTH_DOTS_MIN);
    expect(mergeIpPrinterDefaults({ width_dots: WIDTH_DOTS_MAX }).width_dots).toBe(WIDTH_DOTS_MAX);
  });

  it('largeur hors bornes ou invalide -> défaut (576)', () => {
    expect(mergeIpPrinterDefaults({ width_dots: WIDTH_DOTS_MIN - 1 }).width_dots).toBe(576);
    expect(mergeIpPrinterDefaults({ width_dots: WIDTH_DOTS_MAX + 1 }).width_dots).toBe(576);
    expect(mergeIpPrinterDefaults({ width_dots: 999 }).width_dots).toBe(576);
    expect(mergeIpPrinterDefaults({ width_dots: 450.5 }).width_dots).toBe(576);
  });

  it('enabled n’est vrai que pour true strict', () => {
    expect(mergeIpPrinterDefaults({ enabled: undefined }).enabled).toBe(false);
    expect(mergeIpPrinterDefaults({}).enabled).toBe(false);
    expect(mergeIpPrinterDefaults({ enabled: true }).enabled).toBe(true);
  });
});
