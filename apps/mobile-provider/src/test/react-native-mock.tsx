import { createElement, type ReactNode } from "react";

type HostProps = { readonly children?: ReactNode } & Record<string, unknown>;

function host(name: string) {
  return function Host({ children, ...props }: HostProps): ReactNode {
    return createElement(name, props, children);
  };
}

export const View = host("View");
export const Text = host("Text");
export const Pressable = host("Pressable");
export const TextInput = host("TextInput");
export const Switch = host("Switch");
export const ScrollView = host("ScrollView");
export const SafeAreaView = host("SafeAreaView");
export const KeyboardAvoidingView = host("KeyboardAvoidingView");
export const RefreshControl = host("RefreshControl");

// A plain object with the one field Screen/App read. `currentHeight` is a real number on Android and
// null on iOS, so the mock takes the Android path.
export const StatusBar = { currentHeight: 24 as number | null };

export const StyleSheet = {
  create<T>(styles: T): T {
    return styles;
  },
  flatten: (style: unknown): unknown => style,
  absoluteFillObject: {},
};

export const I18nManager = {
  isRTL: false,
  forceRTL: (): void => undefined,
};

export const Linking = {
  openURL: (): Promise<true> => Promise.resolve(true),
  canOpenURL: (): Promise<true> => Promise.resolve(true),
};

export const Platform = {
  OS: "ios" as const,
  Version: 0,
  select: (specifics: Record<string, unknown>): unknown =>
    specifics["ios"] ?? specifics["native"] ?? specifics["default"],
};

export const NativeModules: Record<string, unknown> = {};

export class NativeEventEmitter {
  addListener(): { remove: () => void } {
    return { remove: (): void => undefined };
  }
  removeAllListeners(): void {
    return undefined;
  }
}

export const TurboModuleRegistry = {
  get: (): null => null,
  getEnforcing: (): Record<string, never> => ({}),
};
