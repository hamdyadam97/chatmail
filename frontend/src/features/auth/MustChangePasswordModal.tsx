import { useState, type FormEvent } from 'react';
import { CheckCircle2, ShieldAlert } from 'lucide-react';
import { toUserMessage } from '../../shared/api';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label } from '../../shared/ui';
import { useAuth } from './AuthContext';

/** إلزامي بعد الدخول بكلمة مؤقتة. يوضّح أن الكلمة الجديدة هي كلمة الدخول من الآن
 *  (موظفون كانوا يغيّرونها ثم يعودون للمؤقتة فيُرفضون)، ثم يؤكد التغيير قبل الإغلاق. */
export function MustChangePasswordModal({ onLogout }: { onLogout: () => void }) {
  const { user, changeOwnPassword, finishPasswordChange } = useAuth();
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError('كلمتا المرور الجديدتان غير متطابقتين');
      return;
    }
    setLoading(true);
    try {
      await changeOwnPassword(oldPassword, newPassword, { keepForcedScreen: true });
      setDone(true);
    } catch (err) {
      setError(toUserMessage(err));
    } finally {
      setLoading(false);
    }
  };

  if (done) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/50 p-4">
        <Card className="w-full max-w-md" data-testid="password-changed">
          <CardHeader>
            <div className="flex items-center gap-2 text-emerald-700">
              <CheckCircle2 className="h-5 w-5" />
              <CardTitle>تم تغيير كلمة المرور</CardTitle>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="rounded-lg bg-amber-50 p-3 text-sm leading-7 text-amber-900">
              <strong>من الآن ادخل دائمًا بكلمة المرور الجديدة التي اخترتها.</strong>
              <br />
              كلمة المرور المؤقتة لم تعد تعمل. احفظ الجديدة في مكان آمن، ولا تعطها لأحد.
            </p>
            <Button onClick={finishPasswordChange}>فهمت، متابعة</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/50 p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="flex items-center gap-2 text-amber-600">
            <ShieldAlert className="h-5 w-5" />
            <CardTitle>اختر كلمة مرور جديدة</CardTitle>
          </div>
          <CardDescription>دخلت بكلمة مرور مؤقتة، ولا بد من تغييرها قبل استخدام النظام.</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm leading-7 text-amber-900">
            <strong>انتبه:</strong> كلمة المرور الجديدة التي تكتبها هنا هي التي <strong>ستدخل بها دائمًا</strong> من الآن،
            والكلمة المؤقتة <strong>لن تعمل بعد ذلك</strong>. اختر كلمة تتذكرها.
          </p>
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            {/* يساعد المتصفح على حفظ الكلمة الجديدة مع اسم المستخدم الصحيح */}
            <input type="text" name="username" autoComplete="username" value={user?.username ?? ''} readOnly hidden />
            <div>
              <Label htmlFor="old-password">كلمة المرور المؤقتة (الحالية)</Label>
              <Input
                id="old-password"
                type="password"
                autoComplete="current-password"
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                required
              />
            </div>
            <div>
              <Label htmlFor="new-password">كلمة المرور الجديدة</Label>
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
              />
            </div>
            <div>
              <Label htmlFor="confirm-password">أعد كتابة كلمة المرور الجديدة</Label>
              <Input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
              />
            </div>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <Button type="submit" loading={loading}>
              حفظ كلمة المرور الجديدة
            </Button>
            <Button type="button" variant="ghost" onClick={onLogout}>
              تسجيل الخروج
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
