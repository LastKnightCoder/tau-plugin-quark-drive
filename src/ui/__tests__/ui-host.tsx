import { createContext, useContext, type ComponentProps, type ReactNode } from "react";

// 发布版 @tau/ui 由宿主注入，测试仅替代该边界；插件的状态、网络与提交逻辑均使用真实实现。
export function Button({
  loading,
  loadingText: _loadingText,
  size: _size,
  variant: _variant,
  block: _block,
  ...props
}: ComponentProps<"button"> & {
  loading?: boolean;
  loadingText?: string;
  size?: string;
  variant?: string;
  block?: boolean;
}) {
  return <button {...props} disabled={props.disabled || loading} />;
}
export function Input({
  size: _size,
  ...props
}: Omit<ComponentProps<"input">, "size"> & { size?: string }) {
  return <input {...props} />;
}
export function Textarea(props: ComponentProps<"textarea">) {
  return <textarea {...props} />;
}
export function Spinner() {
  return <span role="status" />;
}
export function Select({
  value,
  options,
  disabled,
  onValueChange,
  "aria-label": label,
}: {
  value: string;
  options: readonly { value: string; label: ReactNode }[];
  disabled?: boolean;
  onValueChange(value: string): void;
  "aria-label"?: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={event => onValueChange(event.target.value)}
    >
      {options.map(option => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
const SegmentContext = createContext<{ change(value: string): void; disabled?: boolean }>({
  change() {},
});
export function Segmented({
  onValueChange,
  disabled,
  children,
}: {
  onValueChange(value: string): void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <SegmentContext.Provider value={{ change: onValueChange, disabled }}>
      {children}
    </SegmentContext.Provider>
  );
}
Segmented.Item = function Item({ value, label }: { value: string; label: string }) {
  const { change, disabled } = useContext(SegmentContext);
  return (
    <button disabled={disabled} onClick={() => change(value)}>
      {label}
    </button>
  );
};
