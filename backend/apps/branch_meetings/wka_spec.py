"""The items of «معيار WKA» (the model «(WKA)–Evaluation For Institute — قياس
وتقييم أداء فرع») and how each is scored. Decisions of 2026-12-22:

* Every percentage is capped at 100. An item that does not apply leaves the
  calculation and its weight goes to the others; what applies but was not done
  scores 0 (a blank figure is «لم يُدخل» = 0).
* An «المتوقع / الفعلي» line counts only once the executive set its target;
  for expenses and salaries the lower the better (target ÷ actual).
* «التسويق الخارجي» is for information only. The «معاملات المؤسسة» item of the
  manager's tasks (standard 0% in the model) counts only when there were any —
  otherwise the manager could never pass ~86%.
* Training ÷ 5: the training evaluation, the trainers' three task criteria, and
  the supervisor's follow-up (his courses, his minutes with the trainers and the
  monthly evaluation ÷ 3).
* Meetings = held ÷ working days; the four weekly reports and «تطبيق المحاضر
  السابقة» come from the system, not from the manager.
* Final = (departments + the executive's supervisory visit) ÷ 2; a month without
  a visit is the departments alone, marked «بدون زيارة إشرافية».

Line kinds — `target`: actual (manager) ÷ target (executive); `low`: the same,
lower is better; `std`: actual ÷ a standard number (config); `share`: part ÷
whole, both from the manager (whole 0 = «لا يوجد», leaves the calculation);
`score`: a score out of `std` the manager gives (e.g. 12 of 15); `late`: 100 −
`std` × late days; `auto`: computed by the system; `count` / `info`: figures
shown and used as a whole, never scored.
"""
from dataclasses import dataclass, replace

SCORED = ("target", "low", "std", "share", "score", "late", "auto")
INPUT = ("target", "low", "std", "share", "score", "late", "count", "info")
MAX_VALUE = 10 ** 12


@dataclass(frozen=True)
class Line:
    key: str
    label: str
    kind: str
    weight: float = 1
    std: float | None = None    # standard (std), maximum (score), penalty per day (late)
    of: str = ""                # share: the key of the whole
    unit: str = ""
    auto: str = ""              # auto: meetings | weekly | follow_ups | visit | class_visits


@dataclass(frozen=True)
class Node:
    key: str
    label: str
    children: tuple = ()
    weight: float = 1
    note: str = ""


def L(*a, **k):
    return Line(*a, **k)


def N(key, label, *children, weight=1, note=""):
    return Node(key, label, tuple(children), weight, note)


RIYAL = "ريال"

INFO = N(
    "info", "بيانات الفرع",
    L("emp_total", "إجمالي عدد الموظفين بالفرع", "info"),
    L("emp_saudi", "عدد السعوديين", "info"),
    L("emp_resident", "عدد غير السعوديين (مقيمين)", "info"),
    L("emp_gosi", "المسجلون بالتأمينات الاجتماعية", "info"),
    L("emp_no_gosi", "غير المسجلين بالتأمينات", "info"),
    L("emp_sponsor", "المسجلون على كفالة المعهد", "info"),
    L("emp_no_sponsor", "غير المسجلين على كفالة المعهد", "info"),
    L("prog_dip", "عدد الدبلومات المعتمدة بالفرع", "info"),
    L("prog_qual", "عدد الدورات التأهيلية المعتمدة", "info"),
    L("prog_dev", "عدد الدورات التطويرية المعتمدة", "info"),
    weight=0, note="للمعلومة — لا تدخل في الدرجة.",
)

FINANCE = N(
    "fin", "القسم المالي",
    N("fin_rev", "الإيرادات وصافي الدخل",
      L("rev_total", "إيرادات التسجيل الكلية", "target", unit=RIYAL),
      L("rev_internal", "إيرادات التسجيل الداخلي", "target", unit=RIYAL),
      L("rev_external", "إيرادات التسجيل الخارجي", "target", unit=RIYAL),
      L("net", "إجمالي الصافي", "target", unit=RIYAL)),
    N("fin_cost", "المصاريف والتكاليف",
      L("expenses", "إجمالي المصاريف", "low", unit=RIYAL),
      L("salaries", "إجمالي الرواتب", "low", unit=RIYAL),
      note="الأقل أفضل: لو الفعلي في حدود المتوقع = 100%."),
    N("fin_coll", "التحصيل",
      L("coll_cont", "تحصيل المستمرين", "target", unit=RIYAL),
      L("coll_drop", "تحصيل المنقطعين", "target", unit=RIYAL),
      L("coll_grad", "تحصيل الخريجين", "target", unit=RIYAL),
      L("coll_stuck", "تحصيل الخريجين المتعثرين", "target", unit=RIYAL)),
    N("fin_close", "إغلاق الشهر",
      L("close_late", "أيام التأخير في إغلاق الشهر", "late", std=10, unit="يوم"),
      note="الإغلاق خلال 30 يوم عمل، وكل يوم تأخير يخصم 10%."),
)

TRAINING = N(
    "trn", "قسم التدريب",
    N("trn_eval", "تقييم التدريب",
      L("dip_students", "طلاب الدبلومات المستمرون", "count"),
      L("dip_attend", "الحضور الفعلي — الدبلومات", "share", of="dip_students"),
      L("crs_students", "طلاب الدورات التأهيلية الفاعلة", "count"),
      L("crs_attend", "الحضور الفعلي — الدورات", "share", of="crs_students"),
      L("dip_grads", "إجمالي خريجي الدبلومات", "count"),
      L("dip_passed", "الناجحون — الدبلومات", "share", of="dip_grads"),
      L("dip_dropped", "المنقطعون والمتعثرون — الدبلومات", "info"),
      L("dip_failed", "الراسبون — الدبلومات", "info"),
      L("dip_untested", "غير المختبرين — الدبلومات", "info"),
      L("crs_grads", "إجمالي الدورات التأهيلية المنتهية", "count"),
      L("crs_passed", "الناجحون — الدورات", "share", of="crs_grads"),
      L("crs_dropped", "المنقطعون والمتعثرون — الدورات", "info"),
      L("crs_failed", "الراسبون — الدورات", "info"),
      L("crs_untested", "غير المختبرين — الدورات", "info"),
      note="الحضور والنجاح للدبلومات والدورات ÷ 4."),
    L("trn_comments", "المدربون: الالتزام بالتعليقات", "score", std=15),
    L("trn_full", "المدربون: التعليق الكامل مع التقارير والمرفقات", "score", std=50),
    L("trn_clean", "المدربون: عدم وجود خصومات وإنذارات", "score", std=15),
    N("trn_sup", "متابعة مشرف التدريب",
      L("sup_courses", "الدورات التي قدّمها المشرف لفريق العمل", "target"),
      L("sup_minutes", "محاضر اجتماعاته مع المدربين لرفع الأداء", "target"),
      L("sup_eval", "تقييم المدير للموظفين شهريًا", "score", std=100),
      L("class_visits", "زيارات الفصول للمدربين", "auto", auto="class_visits"),
      note="متوسط النسب المحسوبة (زيارات الفصول تُحسب لو الفرع له مدربين مسجلين)."),
    note="تقييم التدريب + بنود مهام المدربين الثلاثة + متابعة المشرف ÷ 5.",
)

MARKETING = N(
    "mkt", "قسم التسويق",
    N("mkt_int", "التسويق الداخلي",
      L("reg_dip", "مسجلو الدبلوم", "target"),
      L("reg_qual", "مسجلو الدورات التأهيلية", "target"),
      L("reg_pro", "مسجلو الدورات الاحترافية", "target"),
      L("reg_eng", "مسجلو اللغة الإنجليزية", "target"),
      L("reg_qud", "مسجلو القدرات العامة", "target"),
      L("offers", "العروض المقدمة خلال الشهر من المسوقين", "target"),
      L("offers_reg", "المسجلون من العروض المقدمة", "info"),
      L("ads_printed", "الإعلانات المطبوعة بقسم التسجيل", "info")),
    N("mkt_ext", "التسويق الخارجي",
      L("ext_ads", "الإعلانات الموزعة خلال الشهر", "info"),
      L("ext_celebs", "المشاهير والسوشيال المتعاونون", "info"),
      L("ext_reg", "المسجلون من الإعلانات والزيارات", "info"),
      weight=0, note="للمعلومة — لا يدخل في المعيار."),
    N("mkt_vis", "الزيارات الخارجية",
      L("vis_school", "زيارات المدارس", "std", std=15),
      L("vis_gov", "زيارات الدوائر الحكومية", "std", std=10),
      L("vis_mil", "زيارات القطاعات العسكرية", "std", std=10),
      L("vis_corp", "زيارات الشركات والقطاع الخاص", "std", std=30),
      L("vis_email", "الشركات التي تم التواصل معها بالإيميل", "std", std=200),
      note="نسبة كل نوع ÷ 5."),
    note="التسويق الداخلي + الزيارات الخارجية ÷ 2 (التسويق الخارجي للمعلومة).",
)


def _rubric(prefix, items):
    return tuple(L(f"{prefix}_{k}", label, "score", std=w, weight=w) for k, label, w in items)


ADMIN = N(
    "adm", "القسم الإداري والموارد البشرية",
    N("adm_staff", "تقييم الطاقم الإداري",
      L("staff_total", "عدد الطاقم الإداري والتدريبي", "count"),
      L("staff_contract", "لديهم عقد", "share", of="staff_total"),
      L("staff_gosi", "معتمدون بالتأمينات", "share", of="staff_total"),
      L("staff_tvtc", "معتمدون بالمؤسسة العامة", "share", of="staff_total")),
    N("adm_mgr", "مهام مدير الفرع",
      L("mgr_tasks_total", "مهام المدير على برنامج المهام", "count"),
      L("mgr_tasks_done", "المهام المنجزة", "share", of="mgr_tasks_total"),
      L("mgr_tvtc_total", "معاملات ومراجعات المؤسسة العامة", "count"),
      L("mgr_tvtc_done", "المعاملات المنجزة", "share", of="mgr_tvtc_total"),
      L("mgr_comment", "الالتزام بالتعليق على مهام الموظفين", "score", std=100),
      L("mgr_minutes", "تطبيق المحاضر السابقة (التوصيات المنجزة)", "auto", auto="follow_ups"),
      L("mgr_reports", "التقارير الشاملة الأسبوعية (4 شهريًا)", "auto", auto="weekly"),
      L("mgr_meetings", "الاجتماعات اليومية المنعقدة", "auto", auto="meetings"),
      L("mgr_circulars", "الالتزام بالتعاميم الصادرة من الإدارة العليا", "score", std=100),
      note="مجموع النسب ÷ 7. المعاملات لا تُحسب لو مفيش معاملات في الشهر."),
    N("adm_emp", "مهام الموظفين الإداريين",
      N("adm_rec", "الاستقبال", *_rubric("rec", (
          ("comments", "الالتزام بالتعليقات", 15),
          ("full", "التعليق الكامل مع التقارير والمرفقات", 40),
          ("clean", "عدم وجود خصومات وإنذارات", 15),
          ("present", "تواجد الموظف في مكان عمله بالاستقبال", 15),
          ("offers", "متابعة العروض والرد على الاستفسارات", 15),
      ))),
      N("adm_reg", "القبول والتسجيل والمسوقون", *_rubric("adreg", (
          ("comments", "الالتزام بالتعليقات", 10),
          ("full", "التعليق الكامل مع التقارير والمرفقات", 30),
          ("clean", "عدم وجود خصومات وإنذارات", 15),
          ("clients", "التواصل مع العملاء وقواعد البيانات", 15),
          ("present", "تواجد الموظف بمكتبه دوامًا", 10),
          ("mail", "متابعة الصادر والوارد", 10),
          ("visits", "الرد على الاستفسارات والقيام بالزيارات الخارجية", 10),
      )))),
    N("adm_hr", "مهام موظف الموارد البشرية",
      L("hr_score", "تقييم مهام موظف الموارد البشرية", "score", std=100)),
    N("adm_contracts", "عقود المتدربين",
      L("con_students", "إجمالي المتدربين المسجلين (دبلوم ودورات)", "count"),
      L("con_contracts", "العقود الموقعة", "share", of="con_students", weight=35),
      L("con_pledges", "التعهدات الموقعة", "share", of="con_students", weight=35),
      L("con_bonds", "السندات المالية الموقعة", "share", of="con_students", weight=30)),
    N("adm_div", "التنوع في التسجيل", note="المتوقع والفعلي لكل دبلوم ودورة."),
    N("adm_proj", "المشاريع الخارجية",
      N("prj_qud", "مشروع القدرات العامة (كمي ولفظي)",
        L("prj_qud_vis", "الزيارات الشهرية للمشروع", "target"),
        L("prj_qud_reg", "المسجلون خلال الشهر", "target")),
      N("prj_disc", "مشروع الإفصاح التدريبي",
        L("prj_disc_vis", "الزيارات الشهرية للمشروع", "target"),
        L("prj_disc_co", "الشركات المتعاقدة خلال الشهر", "target")),
      N("prj_grad", "مشروع التخرج — برنامج الموارد البشرية التدريبي",
        L("prj_grad_total", "خريجو الدبلوم (تدريب تعاوني 1+2)", "count"),
        L("prj_grad_paid", "الخريجون المسددون فعليًا", "share", of="prj_grad_total")),
      N("prj_pro", "مشروع الدورات الاحترافية",
        L("prj_pro_vis", "الزيارات الشهرية للمشروع", "target"),
        L("prj_pro_reg", "المسجلون خلال الشهر", "target")),
      N("prj_str", "مشروع دورات التقوية لطلاب المدارس",
        L("prj_str_vis", "الزيارات الشهرية للمشروع", "target"),
        L("prj_str_reg", "المسجلون خلال الشهر", "target")),
      note="مجموع نسب المشاريع ÷ عدد المشاريع المعمول عليها."),
    note="مجموع نسب البنود ÷ عددها.",
)

DEPARTMENTS = N("depts", "تقييم الأقسام", FINANCE, TRAINING, MARKETING, ADMIN, note="مجموع الأقسام الأربعة ÷ 4.")
VISIT = N("visit", "الزيارة الإشرافية من المدير التنفيذي",
          L("visit_score", "متوسط تقييم الزيارات المسجلة هذا الشهر", "auto", auto="visit"))
SECTIONS = ("info", "fin", "trn", "mkt", "adm")

DEFAULT_PROGRAMS = [
    {"key": "office", "label": "دبلوم الإدارة المكتبية"},
    {"key": "hrm", "label": "دبلوم إدارة الموارد البشرية"},
    {"key": "cs", "label": "دبلوم علوم الحاسب"},
    {"key": "cyber", "label": "دبلوم الأمن السيبراني"},
    {"key": "hosp", "label": "دبلوم إدارة المستشفيات"},
    {"key": "cot", "label": "دبلوم الحاسب وتقنية المكاتب"},
    {"key": "data", "label": "إدخال بيانات ومعالجة النصوص"},
    {"key": "pc", "label": "استخدام الحاسب"},
    {"key": "office3", "label": "إدارة مكتبية 3 أشهر"},
    {"key": "office_adv", "label": "إدارة مكتبية متقدمة"},
    {"key": "ic3", "label": "دورات احترافية (IC3)"},
]


def tree(programs=None, overrides=None) -> tuple[Node, Node]:
    """(info, final) with the programmes of «التنوع في التسجيل» and the
    executive's standards and weights applied."""
    programs = DEFAULT_PROGRAMS if programs is None else programs
    overrides = overrides or {}

    def apply(n):
        o = overrides.get(n.key) or {}
        if isinstance(n, Line):
            changes = {}
            if "std" in o and n.kind in ("std", "score", "late"):
                changes["std"] = o["std"]
                if n.kind == "score" and n.weight == n.std:  # a rubric: the weight is its maximum
                    changes["weight"] = o["std"]
            if "weight" in o:
                changes["weight"] = o["weight"]
            return replace(n, **changes) if changes else n
        kids = n.children
        if n.key == "adm_div":
            kids = tuple(L(f"div_{p['key']}", p["label"], "target") for p in programs)
        out = replace(n, children=tuple(apply(c) for c in kids))
        return replace(out, weight=o["weight"]) if "weight" in o else out

    final = N("final", "التقييم النهائي للفرع", apply(DEPARTMENTS), apply(VISIT),
              note="تقييم الأقسام + تقييم الزيارة الإشرافية ÷ 2.")
    return apply(INFO), final


# Scores the manager gives out of 100 — nothing to tune.
OUT_OF_100 = ("sup_eval", "mgr_comment", "mgr_circulars", "hr_score")


def walk(node):
    yield node
    for c in getattr(node, "children", ()):
        yield from walk(c)


def lines(*nodes) -> list[Line]:
    return [n for root in nodes for n in walk(root) if isinstance(n, Line)]


def section_of(*nodes) -> dict[str, str]:
    """{line key: section key} (info, fin, trn, mkt, adm)."""
    out = {}
    for root in nodes:
        for sec in walk(root):
            if getattr(sec, "key", "") in SECTIONS:
                for ln in lines(sec):
                    out[ln.key] = sec.key
    return out


def tunable(info, final) -> list[dict]:
    """What the executive may change: standards (visits, a rubric's maximum,
    the daily penalty) and the weights of the departments and the visit."""
    out = []
    for n in walk(final):
        if isinstance(n, Line) and n.kind in ("std", "score", "late") and n.std is not None \
                and not (n.kind == "score" and n.key in OUT_OF_100):
            out.append({"key": n.key, "label": n.label, "what": "std", "value": n.std})
    for k in ("fin", "trn", "mkt", "adm", "depts", "visit"):
        n = next(x for x in walk(final) if x.key == k)
        out.append({"key": k, "label": n.label, "what": "weight", "value": n.weight})
    return out
