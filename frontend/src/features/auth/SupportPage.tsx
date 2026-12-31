/** الدعم الفني: صفحة عامة بلا دخول (رابط «الدعم» المطلوب في App Store وGoogle Play). */
import { Link } from 'react-router-dom';
import { SUPPORT_MESSAGE, useSupportNumber, WhatsAppGlyph } from '../../shared/ui/WhatsAppSupport';

export default function SupportPage() {
  const number = useSupportNumber();
  return (
    <main className="mx-auto min-h-screen max-w-2xl bg-white px-6 py-10 leading-8 text-gray-800">
      <h1 className="text-2xl font-bold text-[#28255f]">الدعم الفني</h1>
      <p className="mt-1 text-sm text-gray-500">نظام المراسلات الداخلية — الموقع وتطبيق الموبايل</p>

      <p className="mt-6">
        النظام مخصص لمنسوبي المعاهد وفروعها، والحسابات تنشئها إدارة النظام. لأي مشكلة في الدخول أو استخدام النظام
        أو التطبيق تواصل مع فريق الدعم:
      </p>

      {number ? (
        <a
          href={`https://wa.me/${number}?text=${encodeURIComponent(SUPPORT_MESSAGE)}`}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="support-whatsapp"
          className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#25D366] px-5 py-2.5 font-medium text-white hover:brightness-110"
        >
          <WhatsAppGlyph className="h-5 w-5" />
          الدعم على واتساب
        </a>
      ) : (
        <p className="mt-5 rounded-lg bg-gray-50 p-4 text-sm">تواصل مع مسؤول النظام في مؤسستك.</p>
      )}

      <h2 className="mt-8 text-lg font-bold text-[#28255f]">أسئلة شائعة</h2>
      <ul className="mt-2 list-disc space-y-2 ps-6">
        <li>
          <strong>نسيت كلمة المرور:</strong> اطلب من مسؤول النظام إعادة تعيينها، وستغيّرها أول دخول.
        </li>
        <li>
          <strong>طلب مني كود عند الدخول من جهاز جديد:</strong> اختر «أرسله لمسؤول النظام» واطلب منه الكود، أو «أرسله لي»
          إن كنت مسجّل الدخول على جهاز آخر.
        </li>
        <li>
          <strong>لا تصلني الإشعارات على الموبايل:</strong> اسمح للتطبيق بالإشعارات من إعدادات الهاتف.
        </li>
        <li>
          <strong>حذف الحساب أو بياناته:</strong> يتم عن طريق مسؤول النظام في مؤسستك.
        </li>
      </ul>

      <p className="mt-10 flex gap-6 text-sm">
        <a href="/privacy.html" className="text-[#28255f] underline">
          سياسة الخصوصية
        </a>
        <Link to="/login" className="text-[#28255f] underline">
          تسجيل الدخول
        </Link>
      </p>
    </main>
  );
}
