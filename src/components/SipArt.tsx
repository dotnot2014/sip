/**
 * [INPUT]: depends on nsh primitives (Animated, AnimatedValue, Canvas, Image, cleanup, effect, reduceMotion, View) and appIcons.activeMark
 * [OUTPUT]: exports SipBrewLogo (official brand mark), SipSpinner (60fps native media/action loader), SipWorkingDot (calm pulsing halo for active AI tabs/pills), SipLiveEq playback indicator, and 60fps editorial breathing skeletons (SipArticleSkeleton, SipListSkeleton)
 * [POS]: Signature brand visual identity and calm editorial motion layer across Sip (细品)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Animated, AnimatedValue, Canvas, cleanup, effect, Image, reduceMotion, View } from "nsh";
import { activeMark } from "../store/appIcons";
import { SIP_ACCENT } from "../utils/tokens";

/**
 * Official Sip (细品) Brand Mark:
 * 跟随本机选择的应用图标。
 */
export function SipBrewLogo(props: { size?: number }) {
  const sz = props.size ?? 26;
  return (
    <View
      class="items-center justify-center"
      style={{ width: sz, height: sz }}
    >
      <Image
        src={activeMark()}
        style={{ width: sz, height: sz }}
      />
    </View>
  );
}

/**
 * 60fps Native Circular Arc Spinner for Play/Buffering & Async Action Buttons:
 * Uses native AnimatedValue rotation on Canvas so loading states never jitter or block JS.
 */
export function SipSpinner(props: {
  size?: number;
  color?: string;
  trackColor?: string;
  strokeWidth?: number;
}) {
  const sz = props.size ?? 14;
  const stroke = props.strokeWidth ?? Math.max(1.8, sz * 0.14);
  const color = props.color ?? SIP_ACCENT.mark;
  const track = props.trackColor ?? "rgba(148, 144, 138, 0.28)";

  const phase = new AnimatedValue(0);
  const anim = Animated.loop(
    Animated.keyframes(phase, {
      keyframes: [0, 1],
      duration: 820,
      iterations: 1,
    })
  );
  void anim.start();
  cleanup(() => anim.stop());

  const angle = phase.interpolate({
    inputRange: [0, 1],
    outputRange: [0, Math.PI * 2],
  });

  const c = sz / 2;
  const r = Math.max(2, (sz - stroke) / 2 - 0.5);

  return (
    <Canvas
      style={{ width: sz, height: sz }}
      draw={(cx) => {
        cx.lineCap = "round";
        cx.lineWidth = stroke;

        // Subtle full track ring
        cx.strokeStyle = track;
        cx.beginPath();
        cx.arc(c, c, r, 0, Math.PI * 2);
        cx.stroke();

        // Rotating 250-degree active arc
        cx.save();
        cx.translate(c, c);
        cx.rotate(angle);
        cx.strokeStyle = color;
        cx.beginPath();
        cx.arc(0, 0, r, -Math.PI * 0.5, Math.PI * 0.9);
        cx.stroke();
        cx.restore();
      }}
    />
  );
}

/**
 * Calm 60fps Breathing Working Dot for background AI tabs and mode pills.
 * Expands a soft halo ring without shifting surrounding text or borders.
 */
export function SipWorkingDot(props: { size?: number; color?: string }) {
  const sz = props.size ?? 10;
  const color = props.color ?? SIP_ACCENT.mark;
  const c = sz / 2;
  const innerR = sz * 0.24;

  const phase = new AnimatedValue(0);
  let anim: ReturnType<typeof Animated.loop> | null = null;
  if (!reduceMotion()) {
    anim = Animated.loop(
      Animated.keyframes(phase, {
        keyframes: [0, 1],
        duration: 1400,
        iterations: 1,
      })
    );
    void anim.start();
  }
  cleanup(() => anim?.stop());

  const haloR = phase.interpolate({
    inputRange: [0, 1],
    outputRange: [innerR, sz * 0.46],
    extrapolate: "clamp",
  });
  const haloAlpha = phase.interpolate({
    inputRange: [0, 0.2, 1],
    outputRange: [0.42, 0.34, 0],
    extrapolate: "clamp",
  });

  return (
    <Canvas
      style={{ width: sz, height: sz }}
      draw={(cx) => {
        if (!reduceMotion()) {
          cx.save();
          cx.globalAlpha = haloAlpha;
          cx.fillStyle = color;
          cx.beginPath();
          cx.arc(c, c, haloR, 0, Math.PI * 2);
          cx.fill();
          cx.restore();
        }
        cx.save();
        cx.globalAlpha = reduceMotion() ? 0.85 : 1;
        cx.fillStyle = color;
        cx.beginPath();
        cx.arc(c, c, innerR, 0, Math.PI * 2);
        cx.fill();
        cx.restore();
      }}
    />
  );
}

/**
 * Compact 4-bar Live Audio Equalizer (SubCast signature playback indicator):
 * Dances organically when `playing()` is true, settles to calm minimal dots when paused.
 */
export function SipLiveEq(props: { playing: () => boolean; light?: boolean }) {
  const phase = new AnimatedValue(0);
  let anim: ReturnType<typeof Animated.loop> | null = null;

  effect(() => {
    const active = props.playing();
    anim?.stop();
    if (active) {
      anim = Animated.loop(
        Animated.keyframes(phase, {
          keyframes: [0, 1],
          duration: 920,
          iterations: 1,
        })
      );
      void anim.start();
    } else {
      phase.set(0);
    }
  });
  cleanup(() => anim?.stop());

  const h1 = phase.interpolate({ inputRange: [0, 0.4, 0.8, 1], outputRange: [3, 11, 5, 3] });
  const h2 = phase.interpolate({ inputRange: [0, 0.3, 0.7, 1], outputRange: [9, 4, 13, 9] });
  const h3 = phase.interpolate({ inputRange: [0, 0.5, 1], outputRange: [5, 12, 5] });
  const h4 = phase.interpolate({ inputRange: [0, 0.45, 0.9, 1], outputRange: [7, 3, 10, 7] });

  return (
    <Canvas
      style={{ width: 18, height: 14 }}
      draw={(cx) => {
        cx.lineCap = "round";
        cx.lineWidth = 2;
        cx.strokeStyle = SIP_ACCENT.mark;
        const active = props.playing();
        const cols = [
          { x: 3, h: h1 },
          { x: 7, h: h2 },
          { x: 11, h: h3 },
          { x: 15, h: h4 },
        ];
        for (const c of cols) {
          cx.beginPath();
          if (active) {
            cx.moveTo(c.x, c.h.mul(-0.5).add(7));
            cx.lineTo(c.x, c.h.mul(0.5).add(7));
          } else {
            cx.moveTo(c.x, 6);
            cx.lineTo(c.x, 8);
          }
          cx.stroke();
        }
      }}
    />
  );
}

/**
 * Editorial Magazine Breathing Skeleton for ArticleReader:
 * 60fps gentle alabaster opacity pulse matching real paragraph & visual rhythm.
 */
export function SipArticleSkeleton(props: { includeHeader?: boolean }) {
  const pulse = new AnimatedValue(0);
  const anim = Animated.loop(
    Animated.keyframes(pulse, {
      keyframes: [0, 1],
      duration: 1500,
      iterations: 1,
    })
  );
  void anim.start();
  cleanup(() => anim.stop());

  const opacity = pulse.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.45, 0.92, 0.45],
  });

  const bar = (widthPct: `${number}%`, height = 14) => (
    <View
      class="rounded-md bg-muted"
      style={{ width: widthPct, height, opacity }}
    />
  );

  return (
    <View testID="article-skeleton" class="w-full flex-col gap-6 pt-1">
      <If when={Boolean(props.includeHeader)}>
        <View class="gap-3.5 pb-6 border-b border-border">
          {bar("24%", 12)}
          {bar("88%", 28)}
          {bar("62%", 28)}
        </View>
      </If>

      {/* Paragraph 1 */}
      <View class="gap-3">
        {bar("98%", 15)}
        {bar("94%", 15)}
        {bar("86%", 15)}
        {bar("64%", 15)}
      </View>

      {/* Subtle Editorial Figure Placeholder */}
      <View
        class="w-full rounded-xl bg-muted"
        style={{ height: 176, opacity }}
      />

      {/* Paragraph 2 */}
      <View class="gap-3">
        {bar("96%", 15)}
        {bar("92%", 15)}
        {bar("95%", 15)}
        {bar("72%", 15)}
      </View>

      {/* Paragraph 3 */}
      <View class="gap-3">
        {bar("90%", 15)}
        {bar("84%", 15)}
        {bar("54%", 15)}
      </View>
    </View>
  );
}

/**
 * Calm Breathing Card Skeleton for StreamList & PreviewDrawer initial loads.
 */
export function SipListSkeleton(props: { rows?: number }) {
  const pulse = new AnimatedValue(0);
  const anim = Animated.loop(
    Animated.keyframes(pulse, {
      keyframes: [0, 1],
      duration: 1500,
      iterations: 1,
    })
  );
  void anim.start();
  cleanup(() => anim.stop());

  const opacity = pulse.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.42, 0.88, 0.42],
  });

  const count = props.rows ?? 5;
  const items = Array.from({ length: count }, (_, i) => i);

  return (
    <View class="w-full flex-col gap-2.5 px-3 py-3">
      <Each of={items}>
        {() => (
          <View
            class="rounded-xl border border-border bg-card p-3.5 gap-2.5"
            style={{ opacity }}
          >
            <View class="flex-row items-center justify-between">
              <View class="rounded bg-muted" style={{ width: "32%", height: 10 }} />
              <View class="rounded bg-muted" style={{ width: "16%", height: 10 }} />
            </View>
            <View class="rounded bg-muted" style={{ width: "90%", height: 14 }} />
            <View class="rounded bg-muted" style={{ width: "68%", height: 12 }} />
          </View>
        )}
      </Each>
    </View>
  );
}
