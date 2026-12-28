import { Alert } from "react-native";

import { renameTopic } from "@/db/actions";
import { db } from "@/db/client";
import type { TopicRow } from "@/library/join";
import { haptic } from "@/ui/haptics";

import { topicNameError } from "./topicName";

/**
 * Renames a topic with the system prompt, as chats and collections do. The same name rules as adding one apply: a name
 * that breaks one says so and asks again with what was typed.
 */
export function promptTopicName(topic: TopicRow, topics: TopicRow[], draft: string = topic.name): void {
  Alert.prompt(
    "Rename topic",
    undefined,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Save", onPress: (value?: string) => save(topic, topics, value ?? "") },
    ],
    "plain-text",
    draft,
  );
}

function save(topic: TopicRow, topics: TopicRow[], name: string): void {
  const error = topicNameError(name, topics, topic.id);
  if (error) {
    Alert.alert(error, undefined, [{ text: "OK", onPress: () => promptTopicName(topic, topics, name) }]);
    return;
  }

  renameTopic(db, topic.id, name);
  haptic("success");
}
