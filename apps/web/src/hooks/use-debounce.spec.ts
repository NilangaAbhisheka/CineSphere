import { act, renderHook } from '@testing-library/react';
import { useDebounce } from './use-debounce';

describe('useDebounce', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  it('starts with the initial value and emits only the latest search after 400 ms of inactivity', () => {
    const { result, rerender } = renderHook((text: string) => useDebounce(text), {
      initialProps: 'old',
    });
    rerender('new');
    act(() => {
      jest.advanceTimersByTime(300);
    });
    rerender('new title');
    act(() => {
      jest.advanceTimersByTime(399);
    });
    expect(result.current).toBe('old');
    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(result.current).toBe('new title');
  });
  it('reschedules on delay changes and releases pending work on unmount', () => {
    const { result, rerender, unmount } = renderHook(
      ({ delay, value }) => useDebounce(value, delay),
      { initialProps: { delay: 10, value: 'first' } },
    );
    rerender({ delay: 10, value: 'second' });
    rerender({ delay: 50, value: 'second' });
    act(() => {
      jest.advanceTimersByTime(10);
    });
    expect(result.current).toBe('first');
    act(() => {
      jest.advanceTimersByTime(40);
    });
    expect(result.current).toBe('second');
    rerender({ delay: 10, value: 'third' });
    unmount();
    expect(jest.getTimerCount()).toBe(0);
  });
});
