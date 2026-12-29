import { ScrollView } from "react-native";

import { SelectableText } from "@/theme/components/SelectableText";
import { BottomSheet } from "@/ui/BottomSheet";

type RawTextSheetProps = { visible: boolean; rawBody: string; onClose: () => void };

/** What the owner actually said, before Clean it up, read-only. */
export function RawTextSheet({ visible, rawBody, onClose }: RawTextSheetProps) {
  return (
    <BottomSheet visible={visible} onClose={onClose} testID="take-raw-sheet" title="What you said">
      <ScrollView style={{ maxHeight: 360 }}>
        <SelectableText testID="take-raw-text">{rawBody}</SelectableText>
      </ScrollView>
    </BottomSheet>
  );
}
