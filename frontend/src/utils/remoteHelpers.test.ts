import { describe, expect, it } from 'vitest';
import {
  baseName,
  extLower,
  isJobInputCompatible,
  joinRemotePath,
  normalizeScheduler,
  resolveDirTarget,
  shDirArg,
  shQuote,
} from './remoteHelpers';

describe('remoteHelpers path, shell quoting, and scheduler guards', () => {
  it('safely quotes arbitrary paths including single quotes and shell metacharacters', () => {
    expect(shQuote("5'-GMP.fchk")).toBe("'5'\\''-GMP.fchk'");
    expect(shQuote('a; rm -rf /')).toBe("'a; rm -rf /'");
    expect(shDirArg('~')).toBe('"$HOME"');
    expect(shDirArg('~/jobs/run 1/')).toBe('"$HOME"/\'jobs/run 1\'');
    expect(shDirArg('/scratch/user')).toBe("'/scratch/user'");
  });

  it('normalizes remote paths and cd targets consistently', () => {
    expect(extLower('/tmp/CH4.OUT')).toBe('.out');
    expect(extLower('Makefile')).toBe('');
    expect(baseName('dir\\jobs\\mol.fchk')).toBe('mol.fchk');
    expect(joinRemotePath('/scratch/', 'a.fchk')).toBe('/scratch/a.fchk');
    expect(joinRemotePath('~', 'a.fchk')).toBe('~/a.fchk');
    expect(resolveDirTarget('~/work', '/tmp', '/home/u')).toBe('/home/u/work');
    expect(resolveDirTarget('sub', '/scratch/run', '/home/u')).toBe('/scratch/run/sub');
    expect(resolveDirTarget('"/opt/app"', '/scratch', '/home/u')).toBe('/opt/app');
  });

  it('validates job software input extensions and scheduler names', () => {
    expect(isJobInputCompatible('gaussian', 'opt.gjf')).toBe(true);
    expect(isJobInputCompatible('gaussian', 'opt.inp')).toBe(false);
    expect(isJobInputCompatible('orca', 'freq.inp')).toBe(true);
    expect(isJobInputCompatible('multiwfn', 'mol.fchk')).toBe(true);
    expect(isJobInputCompatible('gromacs', 'md.tpr')).toBe(true);
    expect(normalizeScheduler('SLURM')).toBe('slurm');
    expect(normalizeScheduler('sge')).toBe('sge');
    expect(normalizeScheduler('PBS')).toBe('pbs');
    expect(normalizeScheduler('none')).toBe('none');
    expect(normalizeScheduler('custom')).toBe('unknown');
  });
});
