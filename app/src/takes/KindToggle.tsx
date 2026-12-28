import { SegmentedControl } from "@/ui/SegmentedControl";

import { TAKE_KIND_LABELS, type TakeKind } from "./takes";

const KINDS: readonly TakeKind[] = ["opinion", "talking_point"];

/** Two-segment Opinion | Talking point control. */
export function KindToggle({
  value,
  onChange,
  testIDPrefix,
}: {
  value: TakeKind;
  onChange: (kind: TakeKind) => void;
  testIDPrefix: string;
}) {
  return (
    <SegmentedControl
      options={KINDS.map((key) => ({ key, label: TAKE_KIND_LABELS[key] }))}
      value={value}
      onChange={onChange}
      testIDPrefix={testIDPrefix}
    />
  );
}
