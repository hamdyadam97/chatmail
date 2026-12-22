/** موقع الموبايل لحضور الاجتماع اليومي: يُطلب عند الضغط فقط (لا تتبع في الخلفية)،
 * ويرسل مرة واحدة؛ الخادم يحسب المسافة من الفرع ولا يحفظ الإحداثيات.
 *
 * expo-location مكتبة native: التطبيقات المثبتة قبل إضافتها (APK 5.0.0 القديم) يصلها
 * التحديث عبر الهواء لكن من غير الوحدة. لذلك تُحمَّل عند الحاجة فقط داخل try —
 * لو مش موجودة تظهر رسالة «حدّث التطبيق» بدل ما التطبيق كله يقع عند الفتح. */
import type * as LocationModule from 'expo-location';

export interface Position {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  mocked: boolean;
}

export class LocationError extends Error {}

let cached: typeof LocationModule | null | undefined;

function loadLocation(): typeof LocationModule | null {
  if (cached !== undefined) return cached;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cached = require('expo-location') as typeof LocationModule;
  } catch {
    cached = null;
  }
  return cached;
}

/** هل نسخة التطبيق المثبتة فيها خدمة الموقع؟ */
export function locationAvailable(): boolean {
  return loadLocation() !== null;
}

export async function currentPosition(): Promise<Position> {
  const Location = loadLocation();
  if (!Location) {
    throw new LocationError('نسخة التطبيق دي قديمة ومفيهاش الموقع — حمّل آخر نسخة من التطبيق لتسجيل الحضور من داخل الفرع.');
  }
  let perm;
  try {
    perm = await Location.requestForegroundPermissionsAsync();
  } catch {
    throw new LocationError('نسخة التطبيق دي قديمة ومفيهاش الموقع — حمّل آخر نسخة من التطبيق لتسجيل الحضور من داخل الفرع.');
  }
  if (perm.status !== 'granted') {
    throw new LocationError('اسمح للتطبيق بالموقع (أثناء الاستخدام) — الحضور يحتاج التأكد إنك داخل الفرع.');
  }
  if (!(await Location.hasServicesEnabledAsync())) {
    throw new LocationError('شغّل الموقع (GPS) من إعدادات الموبايل وحاول مرة أخرى.');
  }
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High, mayShowUserSettingsDialog: true });
  return {
    latitude: pos.coords.latitude,
    longitude: pos.coords.longitude,
    accuracy: pos.coords.accuracy,
    mocked: Boolean(pos.mocked),
  };
}
