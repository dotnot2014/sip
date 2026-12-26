/**
 * [INPUT]: appIcons 提供已解锁队列和选用动作。nsh 提供原生动画与减少动态效果偏好。
 * [OUTPUT]: IconReward 逐张展示新图标，允许直接换上、稍后处理和失败重试。
 * [POS]: SipShell 提供可用位置。避开弹窗和下载浮窗。卡片不夺取阅读焦点。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Animated, AnimatedValue, cleanup, Image, reduceMotion, signal, Text, View } from "nsh";
import { type RewardId, activeIcon, dismissIconReward, iconRewards, marks, pendingIcon, updateIcons } from "../store/appIcons";
import { t } from "../utils/i18n";
import { SipButton } from "./SipButton";

// 同一条时间线驱动图标起跳、回弹与纸屑散落。整段只播一次。
const ribbons = [
  [-38, -9, "#F78B29"], [-29, -32, "#F6BA2B"], [-6, -39, "#EA6959"],
  [21, -37, "#4EB59C"], [37, -19, "#FAB829"], [39, 7, "#F77646"],
  [31, 27, "#EBA222"], [-33, 24, "#4DB5A1"],
] as const;

function Prize(props: { id: RewardId }) {
  const still = reduceMotion();
  const time = new AnimatedValue(still ? 1 : 0);
  const pose = (values: number[]) => time.interpolate({
    inputRange: [0, 0.13, 0.34, 0.51, 0.68, 0.85, 1], outputRange: values,
  });
  const scale = pose([0.45, 0.82, 1.1, 0.94, 1.035, 1, 1]);
  const translateY = pose([9, 4, -8, 2, -2, 0, 0]);
  const rotate = pose([-13, -9, 8, -5, 3, 0, 0]);
  const spread = pose([0, 0, 0.87, 1, 1.04, 1.06, 1.07]);
  const fade = pose([0, 0, 1, 1, 0.86, 0.3, 0]);
  const drop = pose([0, 0, -2, -1, 4, 9, 15]);
  if (!still) {
    const hop = Animated.timing(time, { toValue: 1, duration: 1080, easing: "linear" });
    void hop.start();
    cleanup(() => hop.stop());
  }
  return (
    <View class="relative items-center justify-center shrink-0" style={{ width: 88, height: 96, pointerEvents: "none" }}>
      <If when={!still}>
        <Each of={ribbons}>
          {(piece) => (
            <View class="absolute rounded-full" style={{
              left: 42, top: 44, width: 4, height: 8, backgroundColor: piece()[2], opacity: fade,
              transform: [
                { translateX: spread.mul(piece()[0]) },
                { translateY: spread.mul(piece()[1]).add(drop) },
                { rotate: time.mul(piece()[0] * 8) },
              ],
            }} />
          )}
        </Each>
      </If>
      <View style={{ transform: [{ translateY }, { rotate }, { scale }] }}>
        <Image src={marks[props.id]} style={{ width: 60, height: 60 }} />
      </View>
    </View>
  );
}

function RewardCard(props: { id: RewardId; bottom: () => number | null }) {
  const id = props.id;
  const failed = signal(false);
  const dismiss = () => dismissIconReward(id);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const pause = () => clearTimeout(timeout);
  const resume = () => {
    pause();
    if (!failed()) timeout = setTimeout(dismiss, 15000);
  };
  resume();
  cleanup(pause);
  const use = async () => {
    if (pendingIcon()) return;
    pause();
    await updateIcons(id);
    // 成功后由图鉴移除本项。失败时卡片保留，用户可以重试。
    if (activeIcon() !== id) failed.set(true);
  };
  return (
    <View testID="icon-reward" class="absolute right-5 rounded-2xl border border-border bg-popover shadow-lg flex-row items-center gap-2 pl-2 pr-4 py-3"
      style={{ width: 358, borderCurve: "continuous",
        ...(props.bottom() === null ? { top: 88 } : { bottom: props.bottom() ?? 84 }) }}
      onMouseEnter={pause} onMouseLeave={resume}>
      <Prize id={id} />
      <View class="flex-1 gap-1">
        <Text class="text-[15px] font-semibold text-foreground">
          {t("iconShelf.unlocked", { name: t(`iconShelf.${id}`) })}
        </Text>
        <Text class="text-[12px] leading-[17px] text-muted-foreground">
          {failed() ? t("iconShelf.retry") : t(`iconShelf.story_${id}`)}
        </Text>
        <View class="mt-1 flex-row gap-1 items-center">
          <SipButton testID="icon-reward-use" size="sm" variant="accent" label={t("iconShelf.wear")}
            disabled={pendingIcon} onPress={use} />
          <SipButton testID="icon-reward-later" size="sm" variant="ghost" label={t("iconShelf.later")}
            disabled={pendingIcon} onPress={dismiss} />
        </View>
      </View>
    </View>
  );
}

export function IconReward(props: { blocked: () => boolean; bottom: () => number | null }) {
  return (
    <Each of={iconRewards().length && !props.blocked() ? iconRewards().slice(0,1) : []} key={id => id}>
      {(item) => <RewardCard id={item()} bottom={props.bottom} />}
    </Each>
  );
}
