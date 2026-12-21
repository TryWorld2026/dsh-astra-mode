import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { AstraSettings } from '../../src/client/AstraSettings.tsx';
import { ClientError } from '../../src/client/api.ts';
import { DEFAULT_CONFIG } from '../../src/shared/defaults.ts';

vi.mock('../../src/client/api.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/client/api.ts')>();
  return { ...actual, fetchConfig: vi.fn(), saveConfig: vi.fn() };
});

import * as api from '../../src/client/api.ts';

const fetchConfigMock = vi.mocked(api.fetchConfig);
const saveConfigMock = vi.mocked(api.saveConfig);

async function renderLoaded() {
  fetchConfigMock.mockResolvedValue({ config: DEFAULT_CONFIG });
  render(<AstraSettings />);
  await screen.findByLabelText('默认墙钟上限（分钟 · 0 关闭）');
}

beforeEach(() => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN');
  fetchConfigMock.mockReset();
  saveConfigMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AstraSettings', () => {
  it('loads defaults and saves an edited patch', async () => {
    await renderLoaded();
    expect((screen.getByLabelText('默认连续无进展轮数（0 关闭）') as HTMLInputElement).value).toBe('3');
    expect((screen.getByLabelText('默认最大轮数') as HTMLInputElement).value).toBe('64');
    expect((screen.getByLabelText('默认连续验收失败上限（0 关闭）') as HTMLInputElement).value).toBe('3');
    expect((screen.getByLabelText('默认验收超时（秒）') as HTMLInputElement).value).toBe('600');
    expect((screen.getByLabelText('默认验收命令（可选）') as HTMLInputElement).value).toBe('');

    fireEvent.change(screen.getByLabelText('默认墙钟上限（分钟 · 0 关闭）'), { target: { value: '45' } });
    fireEvent.change(screen.getByLabelText('默认连续无进展轮数（0 关闭）'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('默认最大轮数'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('默认连续验收失败上限（0 关闭）'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('默认验收超时（秒）'), { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText('默认验收命令（可选）'), { target: { value: 'pnpm test' } });
    fireEvent.change(screen.getByLabelText('算作“有进展”的写工具'), { target: { value: 'write, edit，bash  write' } });
    fireEvent.click(screen.getByRole('checkbox'));

    const savedConfig = {
      ...DEFAULT_CONFIG,
      defaultMaxWallMinutes: 45, defaultMaxStallRounds: 5, defaultMaxGoalRounds: 10, defaultMaxVerifyFailures: 2,
      defaultVerifyCommand: 'pnpm test',
      verifyTimeoutMs: 120_000, progressTools: ['write', 'edit', 'bash'], promptHint: false,
    };
    saveConfigMock.mockResolvedValue({ config: savedConfig });
    fireEvent.click(screen.getByRole('button', { name: '保存默认值' }));

    await waitFor(() => expect(saveConfigMock).toHaveBeenCalledTimes(1));
    expect(saveConfigMock).toHaveBeenCalledWith({
      defaultMaxWallMinutes: 45,
      defaultMaxStallRounds: 5,
      defaultMaxGoalRounds: 10,
      defaultMaxVerifyFailures: 2,
      defaultVerifyCommand: 'pnpm test',
      verifyTimeoutMs: 120_000,
      progressTools: ['write', 'edit', 'bash'],
      promptHint: false,
    });

    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('已保存');
    expect((screen.getByLabelText('默认墙钟上限（分钟 · 0 关闭）') as HTMLInputElement).value).toBe('45');
    expect((screen.getByLabelText('算作“有进展”的写工具') as HTMLInputElement).value).toBe('write, edit, bash');
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  });

  it('refuses to save when the progress tool list is empty', async () => {
    await renderLoaded();
    fireEvent.change(screen.getByLabelText('算作“有进展”的写工具'), { target: { value: ' , ， ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存默认值' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('输入不合法：算作“有进展”的写工具');
    expect(saveConfigMock).not.toHaveBeenCalled();
  });

  it('shows a save error from the host', async () => {
    await renderLoaded();
    saveConfigMock.mockRejectedValue(new ClientError('VALIDATION', 'verifyTimeoutMs is out of range'));
    fireEvent.click(screen.getByRole('button', { name: '保存默认值' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('输入不合法：verifyTimeoutMs is out of range');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows a load error and retries', async () => {
    fetchConfigMock.mockRejectedValueOnce(new ClientError('NETWORK', 'down')).mockResolvedValueOnce({ config: DEFAULT_CONFIG });
    render(<AstraSettings />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('无法连接插件后台：down');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByLabelText('默认最大轮数')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchConfigMock).toHaveBeenCalledTimes(2);
  });
});
