import { requireOptionalNativeModule } from 'expo-modules-core';

export interface ReminderSettings {
  enabled: boolean;
  time: string;
}

interface StudyToolsNativeModule {
  saveJson(text: string): Promise<boolean>;
  openJson(): Promise<string | null>;
  sha256(text: string): string;
  updateToday(date: string, done: number, pending: number, minutes: number): void;
  configureReminder(enabled: boolean, time: string): void;
  getReminder(): ReminderSettings;
  takeShare(): string | null;
  addListener(
    eventName: 'onShare',
    listener: () => void,
  ): {
    remove(): void;
  };
}

const nativeModule = requireOptionalNativeModule<StudyToolsNativeModule>('StudyTools');

function requireStudyTools(): StudyToolsNativeModule {
  if (!nativeModule) {
    throw new Error('StudyTools native module is unavailable.');
  }
  return nativeModule;
}

export async function saveJson(text: string): Promise<boolean> {
  return requireStudyTools().saveJson(text);
}

export async function openJson(): Promise<string | null> {
  return requireStudyTools().openJson();
}

export function sha256(text: string): string {
  return requireStudyTools().sha256(text);
}

export function updateToday(
  date: string,
  done: number,
  pending: number,
  minutes: number,
): void {
  requireStudyTools().updateToday(date, done, pending, minutes);
}

export function configureReminder(enabled: boolean, time: string): void {
  requireStudyTools().configureReminder(enabled, time);
}

export function getReminder(): ReminderSettings {
  return requireStudyTools().getReminder();
}

export function takeShare(): string | null {
  return requireStudyTools().takeShare();
}

export function onShare(callback: () => void): () => void {
  const subscription = requireStudyTools().addListener('onShare', callback);
  let subscribed = true;
  return () => {
    if (subscribed) {
      subscribed = false;
      subscription.remove();
    }
  };
}

const StudyTools = {
  saveJson,
  openJson,
  sha256,
  updateToday,
  configureReminder,
  getReminder,
  takeShare,
  onShare,
};

export default StudyTools;
