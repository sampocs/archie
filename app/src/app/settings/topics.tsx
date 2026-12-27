import { useRouter } from "expo-router";

import { DomainsView } from "@/library/DomainsView";
import { useLibraryData } from "@/library/useLibraryData";
import { Screen } from "@/theme/components/Screen";

export default function TopicsScreen() {
  const router = useRouter();
  const data = useLibraryData();

  return (
    <Screen title="Topics" onBack={router.back}>
      <DomainsView data={data} />
    </Screen>
  );
}
