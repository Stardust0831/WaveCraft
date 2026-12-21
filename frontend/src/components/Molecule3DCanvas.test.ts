import { expect, it } from 'vitest';
import { chargeToHexColor, deviationToBwrHex } from './Molecule3DCanvas';

it('preserves sRGB midtones on both sides of the deviation scale', () => {
  expect(deviationToBwrHex(-0.5, 1)).toBe(0x8f8fff);
  expect(deviationToBwrHex(0.5, 1)).toBe(0xff8f8f);
});

it('preserves sRGB midtones for negative and positive charges', () => {
  expect(chargeToHexColor(-0.5)).toBe(0xeb9c99);
  expect(chargeToHexColor(0.5)).toBe(0x94bdf2);
});
