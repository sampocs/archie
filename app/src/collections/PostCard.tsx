import { Image } from "expo-image";
import { Linking, Pressable, StyleSheet, View } from "react-native";

import { Text } from "@/theme/components/Text";
import { fontFamily } from "@/theme/type";
import { useTheme } from "@/theme/useTheme";
import { haptic } from "@/ui/haptics";

import { formatDuration, isVideo, postByline, savedDate, type CollectionItemRow } from "./collections";

// `collectionName` says where the post is saved, in a list that mixes collections (search).
type PostCardProps = { item: CollectionItemRow; collectionName?: string };

/**
 * One saved post as a compact row: a small picture beside where it's from, when it was saved, its caption and note. The
 * caption is cut short so several posts fit on screen, since the original has the rest; the note is only here, so it
 * shows whole. A text-only post has no picture; a video without a thumbnail keeps a neutral tile for its play mark.
 * Its long-press menu comes from the `LongPressMenu` wrapped around it.
 */
export function PostCard({ item, collectionName }: PostCardProps) {
  const theme = useTheme();
  const isLight = theme.scheme === "light";
  // Blank lines in a post would use up the few lines its caption gets.
  const caption = (item.title ?? item.url).replace(/\s+/g, " ");
  const hasMedia = Boolean(item.imageUrl) || isVideo(item);
  // Three lines fit beside the picture; a line under the caption takes the third one's place, so rows stay the same height.
  const hasLineBelow = Boolean(item.note) || collectionName !== undefined;

  return (
    <Pressable
      testID={`collection-post-${item.id}`}
      onPress={() => {
        haptic("light");
        // Opens in X, YouTube or Safari: nothing plays inside Archie.
        void Linking.openURL(item.url);
      }}
      style={[
        styles.card,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.cardEdge },
        isLight && styles.shadow,
      ]}
    >
      {hasMedia ? (
        <View style={[styles.media, { backgroundColor: theme.colors.press }]}>
          {item.imageUrl ? (
            <Image source={{ uri: item.imageUrl }} contentFit="cover" style={StyleSheet.absoluteFill} />
          ) : null}
          {isVideo(item) ? (
            <View style={styles.play}>
              <Text style={styles.playGlyph}>▶</Text>
            </View>
          ) : null}
          {item.durationSeconds !== null ? (
            <View style={styles.duration}>
              <Text style={styles.durationText}>{formatDuration(item.durationSeconds)}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      <View style={styles.body}>
        <View style={styles.metaRow}>
          <Text variant="secondary" tone="ink3" numberOfLines={1} style={styles.byline}>
            {postByline(item)}
          </Text>
          <Text variant="secondary" tone="ink3">
            {savedDate(item.createdAt)}
          </Text>
        </View>
        <Text variant="body" numberOfLines={hasMedia && hasLineBelow ? 2 : 3} style={styles.caption}>
          {caption}
        </Text>
        {item.note ? (
          <Text variant="secondary" tone="ink2" style={{ fontStyle: "italic" }}>
            {item.note}
          </Text>
        ) : null}
        {collectionName ? (
          <Text variant="secondary" tone="ink3" numberOfLines={1}>
            {`in ${collectionName}`}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    gap: 12,
    padding: 10,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  shadow: { shadowColor: "#0E0E0C", shadowOpacity: 0.06, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } },
  media: { width: 112, height: 76, borderRadius: 10, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  play: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(0,0,0,0.45)",
    alignItems: "center",
    justifyContent: "center",
  },
  playGlyph: { color: "#FFFFFF", fontSize: 11 },
  duration: {
    position: "absolute",
    right: 5,
    bottom: 5,
    backgroundColor: "rgba(0,0,0,0.5)",
    borderRadius: 5,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  durationText: { color: "#FFFFFF", fontFamily: fontFamily.mono, fontSize: 10 },
  body: { flex: 1, justifyContent: "center", gap: 3 },
  metaRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  byline: { flexShrink: 1 },
  // Three of these and the line above them come to the picture's height.
  caption: { lineHeight: 18 },
});
