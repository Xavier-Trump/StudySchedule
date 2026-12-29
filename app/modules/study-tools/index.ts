import { requireOptionalNativeModule } from 'expo-modules-core';

interface StudyToolsNativeModule {
  saveJson(text: string): Promise<boolean>;
  openJson(): Promise<string | null>;
  sha256(text: string): string;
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

const StudyTools = {
  saveJson,
  openJson,
  sha256,
};

export default StudyTools;
