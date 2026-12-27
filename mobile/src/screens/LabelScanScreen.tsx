import { useRef, useState } from "react";
import { Image, ScrollView, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { Ionicons } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import {
  CameraBar,
  CameraButton,
  CameraGuide,
  CameraPermission,
  Processing,
  Shutter,
  useHardwareBack,
} from "../components/camera";
import { Card, Notice, PrimaryButton, Text } from "../components/ui";
import { ocrAvailable, runOcr, type OcrResult } from "../capture/ocr";
import { parseLabel, type LabelReading, type Nutrients } from "../capture/labelParse";
import { assessLabel, type Finding, type Severity } from "../capture/labelRisk";
import { containTransform, projectBox } from "../capture/transform";
import { palettes } from "../theme/tokens";
import type { RootStackParamList } from "../navigation/types";

type LabelScanProps = NativeStackScreenProps<RootStackParamList, "LabelScan">;

interface Shot {
  uri: string;
  width: number;
  height: number;
  ocr: OcrResult | null;
}

type Phase =
  | { step: "camera" }
  | { step: "processing" }
  | { step: "review"; shot: Shot }
  | { step: "error"; message: string };

const PHOTO_FRAME = { width: 288, height: 320 };

const NUTRIENT_LABELS: readonly [keyof Nutrients, string, string][] = [
  ["calories", "Calories", ""],
  ["totalFatG", "Total fat", " g"],
  ["saturatedFatG", "Saturated fat", " g"],
  ["transFatG", "Trans fat", " g"],
  ["sodiumMg", "Sodium", " mg"],
  ["totalSugarG", "Total sugars", " g"],
  ["addedSugarG", "Added sugars", " g"],
  ["fiberG", "Fiber", " g"],
  ["proteinG", "Protein", " g"],
];

/**
 * Photo of a nutrition facts / ingredients panel: on-device OCR reads it, the
 * label is parsed, and cancer-risk indicators are flagged on the photo. Reads
 * only; nothing is saved.
 */
export function LabelScanScreen({ navigation }: LabelScanProps) {
  const [permission, requestPermission] = useCameraPermissions();
  const [phase, setPhase] = useState<Phase>({ step: "camera" });
  const [torchOn, setTorchOn] = useState(false);
  const cameraRef = useRef<CameraView>(null);
  const capturing = useRef(false);

  useHardwareBack(phase.step === "review" || phase.step === "error", () =>
    setPhase({ step: "camera" }),
  );

  if (permission === null) {
    return <View className="flex-1 bg-cam-paper" />;
  }

  if (!permission.granted) {
    return (
      <CameraPermission
        reason="The camera photographs the nutrition label so it can be read on this phone, offline. Nothing is saved."
        onRequest={() => void requestPermission()}
        onCancel={() => navigation.goBack()}
      />
    );
  }

  const capture = async () => {
    if (capturing.current) {
      return;
    }
    capturing.current = true;
    try {
      // CameraView must stay mounted until the photo resolves: unmounting aborts the capture.
      const photo = await cameraRef.current?.takePictureAsync({ quality: 0.95 });
      if (photo === undefined || photo === null) {
        return;
      }
      setPhase({ step: "processing" });
      const ocr = await runOcr(photo.uri);
      setPhase({
        step: "review",
        shot: { uri: photo.uri, width: photo.width, height: photo.height, ocr },
      });
    } catch (cause) {
      setPhase({
        step: "error",
        message: cause instanceof Error ? cause.message : "Capture failed",
      });
    } finally {
      capturing.current = false;
    }
  };

  if (phase.step === "camera") {
    return (
      <View className="flex-1 bg-cam-paper">
        <CameraView ref={cameraRef} style={{ flex: 1 }} zoom={0} enableTorch={torchOn} />
        <CameraGuide
          text="Frame the Ingredients or Nutrition Facts panel, then capture"
          frame={PHOTO_FRAME}
        />
        <CameraBar>
          <CameraButton icon="close" label="Close" onPress={() => navigation.goBack()} />
          <Shutter label="Take photo of nutrition label" onPress={() => void capture()} />
          <CameraButton
            icon={torchOn ? "flashlight" : "flashlight-outline"}
            label="Torch"
            active={torchOn}
            onPress={() => setTorchOn((on) => !on)}
          />
        </CameraBar>
      </View>
    );
  }

  if (phase.step === "processing") {
    return <Processing title="Reading the label" />;
  }

  if (phase.step === "error") {
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-cam-paper px-8">
        <Text tone="camera" className="text-center">
          {phase.message}
        </Text>
        <PrimaryButton label="Try again" onPress={() => setPhase({ step: "camera" })} />
      </View>
    );
  }

  const { shot } = phase;
  const reading = shot.ocr === null ? null : parseLabel(shot.ocr.lines);
  const assessment = reading === null ? null : assessLabel(reading);
  const findings = assessment?.findings ?? [];

  return (
    <ScrollView className="flex-1 bg-paper" contentContainerClassName="pb-10">
      <StatusBar style="light" />
      <LabelPhoto shot={shot} findings={findings} />

      <View className="gap-4 px-5 pt-5">
        {shot.ocr === null ? (
          <Notice icon="text-outline">
            {ocrAvailable()
              ? "No text found in the photo. Retake it closer to the label."
              : "Reading labels needs the development build (Expo Go has no ML Kit)."}
          </Notice>
        ) : reading === null ? (
          <Notice>
            No nutrition facts or ingredients found. Frame the Ingredients or Nutrition Facts
            panel closely and retake.
          </Notice>
        ) : findings.length === 0 ? (
          <Notice tone="brand" icon="checkmark-circle-outline">
            Nothing on our short list matched this label.
          </Notice>
        ) : null}

        {findings.length > 0 ? (
          <View className="gap-3">
            <Text variant="label" tone="secondary">
              {findings.length === 1 ? "1 risk flag" : `${findings.length} risk flags`}
            </Text>
            {findings.map((finding) => (
              <FindingCard key={finding.id} finding={finding} />
            ))}
          </View>
        ) : null}

        {reading !== null ? <ReadCard reading={reading} /> : null}

        <PrimaryButton
          label="Retake photo"
          icon="camera-reverse-outline"
          variant="secondary"
          onPress={() => setPhase({ step: "camera" })}
        />
        <Text variant="meta" tone="meta">
          General guidance, not medical advice. A short list of IARC-classified ingredients and
          nutrient thresholds is checked on this phone.
        </Text>
      </View>
    </ScrollView>
  );
}

/** Photo with the OCR lines that triggered a finding outlined, severity colored. */
function LabelPhoto({ shot, findings }: { shot: Shot; findings: Finding[] }) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const flagged = new Map<number, Severity>();
  for (const finding of findings) {
    for (const line of finding.lines) {
      if (finding.severity === "high" || !flagged.has(line)) {
        flagged.set(line, finding.severity);
      }
    }
  }
  const transform = containTransform(
    { width: shot.width, height: shot.height },
    box,
  );
  const lines = shot.ocr?.lines ?? [];

  return (
    <View
      className="h-72 bg-cam-paper"
      onLayout={(event) =>
        setBox({
          width: event.nativeEvent.layout.width,
          height: event.nativeEvent.layout.height,
        })
      }
    >
      <Image source={{ uri: shot.uri }} style={{ flex: 1, resizeMode: "contain" }} />
      {box.width > 0
        ? lines.map((line, index) => {
            const severity = flagged.get(index);
            if (severity === undefined || line.bbox === undefined) {
              return null;
            }
            const rect = projectBox(line.bbox, transform);
            const color =
              severity === "high" ? palettes.night.cautionFg : palettes.night.brandText;
            return (
              <View
                key={index}
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: rect.x,
                  top: rect.y,
                  width: rect.width,
                  height: rect.height,
                  borderWidth: 2,
                  borderColor: color,
                  backgroundColor: `${color}33`,
                }}
              />
            );
          })
        : null}
    </View>
  );
}

function FindingCard({ finding }: { finding: Finding }) {
  const high = finding.severity === "high";
  return (
    <View className="gap-1 rounded-2xl border-2 border-outline bg-card p-4">
      <View className="flex-row items-center gap-1.5">
        <Ionicons
          name={high ? "warning-outline" : "alert-circle-outline"}
          size={16}
          color={high ? palettes.night.cautionFg : palettes.night.brandText}
        />
        <Text variant="meta" tone={high ? "caution" : "brand"} className="font-semibold">
          {high ? "High concern" : "Moderate concern"}
        </Text>
      </View>
      <Text variant="title">{finding.title}</Text>
      <Text tone="secondary">{finding.why}</Text>
      <Text variant="meta" tone="meta">
        {finding.evidence} · {finding.source}
      </Text>
    </View>
  );
}

/** What came off the label, so the user can check it against the pack. */
function ReadCard({ reading }: { reading: LabelReading }) {
  const rows = NUTRIENT_LABELS.flatMap(([key, label, unit]) => {
    const value = reading.nutrients[key];
    return value === undefined ? [] : [`${label}: ${value}${unit}`];
  });
  return (
    <Card>
      <Text variant="label" tone="secondary">
        Read from the label
      </Text>
      {reading.servingSize !== null ? (
        <Text variant="meta" className="mt-1">
          Serving size: {reading.servingSize}
        </Text>
      ) : null}
      {rows.length > 0 ? (
        <Text variant="meta" tone="secondary" className="mt-1">
          {rows.join(" · ")}
        </Text>
      ) : null}
      {reading.ingredients.length > 0 ? (
        <Text variant="meta" tone="secondary" className="mt-1" numberOfLines={8}>
          Ingredients: {reading.ingredients.join(", ")}
        </Text>
      ) : null}
    </Card>
  );
}
