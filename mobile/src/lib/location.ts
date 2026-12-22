/** موقع الموبايل لحضور الاجتماع اليومي: يُطلب عند الضغط فقط (لا تتبع في الخلفية)،
 * ويرسل مرة واحدة؛ الخادم يحسب المسافة من الفرع ولا يحفظ الإحداثيات. */
import * as Location from 'expo-location';

export interface Position {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  mocked: boolean;
}

export class LocationError extends Error {}

export async function currentPosition(): Promise<Position> {
  const perm = await Location.requestForegroundPermissionsAsync();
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
