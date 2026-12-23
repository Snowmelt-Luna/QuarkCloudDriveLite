import { useEffect, useRef, useState } from "react";

interface Props {
  /** 当前生效的全局快捷键（空字符串表示未启用） */
  value: string;
  /** 是否已成功注册到系统 */
  active: boolean;
  /** 提交新的组合键；失败时抛出带中文提示的错误 */
  onApply: (accelerator: string) => Promise<void>;
  /** 清除快捷键（停用全局热键） */
  onClear: () => Promise<void>;
}

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta", "OS", "AltGraph"]);
const FUNCTION_KEY_RE = /^F([1-9]|1[0-2])$/;

/** 将键盘事件转换为后端可识别的规范组合键字符串；不支持的键返回 null。 */
function eventToAccelerator(e: KeyboardEvent): string | null {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Win");
  let key = "";
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (FUNCTION_KEY_RE.test(e.code)) key = e.code;
  else if (e.code === "Space") key = "Space";
  else return null;
  return [...mods, key].join("+");
}

/**
 * 全局快捷键录制器：点击后进入录制态，按下组合键提交；Esc 取消。
 * 规则与后端一致：必须包含 Ctrl / Alt / Shift / Win 之一，或单独的功能键 F1–F12。
 */
export default function HotkeyRecorder({ value, active, onApply, onClear }: Props) {
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const applyRef = useRef(onApply);
  applyRef.current = onApply;

  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecording(false);
        setError(null);
        return;
      }
      if (MODIFIER_KEYS.has(e.key)) return; // 等待主键
      const accel = eventToAccelerator(e);
      if (!accel) {
        setError("不支持的按键：请使用字母、数字、F1–F12 或空格");
        return;
      }
      const hasModifier = e.ctrlKey || e.altKey || e.shiftKey || e.metaKey;
      if (!hasModifier && !FUNCTION_KEY_RE.test(e.code)) {
        setError("全局快捷键至少需要一个修饰键（Ctrl / Alt / Shift / Win），F1–F12 可单独使用");
        return;
      }
      setBusy(true);
      setError(null);
      void applyRef
        .current(accel)
        .then(() => {
          setRecording(false);
        })
        .catch((err: unknown) => {
          setError(String(err));
          setRecording(false);
        })
        .finally(() => {
          setBusy(false);
        });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording]);

  const startRecording = () => {
    setError(null);
    setRecording((v) => !v);
  };

  const clear = async () => {
    setBusy(true);
    setError(null);
    try {
      await onClear();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const keys = value ? value.split("+") : [];

  return (
    <div className="hotkey-wrap">
      <div className="hotkey-row">
        <button
          type="button"
          className="hotkey-box"
          data-recording={recording || undefined}
          aria-label="录制全局快捷键"
          disabled={busy}
          onClick={startRecording}
        >
          {recording ? (
            <span className="hotkey-hint">按下组合键…（Esc 取消）</span>
          ) : keys.length > 0 ? (
            <span className="hotkey-keys">
              {keys.map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}
            </span>
          ) : (
            <span className="hotkey-hint">未设置（点击录制）</span>
          )}
        </button>
        <button
          type="button"
          className="btn sm"
          disabled={!value || recording || busy}
          onClick={() => void clear()}
        >
          清除
        </button>
      </div>
      {error ? (
        <div className="hotkey-msg" data-tone="danger" role="alert">
          {error}
        </div>
      ) : !recording && value && !active ? (
        <div className="hotkey-msg" data-tone="warn">
          当前快捷键未生效：可能已被系统或其他程序占用，请更换组合键。
        </div>
      ) : null}
    </div>
  );
}
