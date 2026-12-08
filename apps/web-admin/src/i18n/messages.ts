/**
 * Admin dashboard message catalog.
 *
 * French-first (the operator surface is reviewed by office staff and partners), with Arabic present
 * for every string — a bilingual reviewer is the normal case in Algeria, and retro-fitting RTL is a
 * cost this app does not pay later (AGENTS.md §8).
 *
 * The lookup THROWS on a missing key. A dashboard that silently renders `queue.verify` to an
 * operator making a verification decision is worse than one that fails a test.
 */

import type { Locale } from "@roadhelp/shared";

/** French first for the operator surface; the customer app keeps Arabic as its default. */
export const DEFAULT_LOCALE: Locale = "fr";

type Catalog = Readonly<Record<string, string>>;

const FR: Catalog = {
  "admin.title": "RoadHelp DZ — Administration",
  "common.loading": "Chargement…",
  "common.retry": "Réessayer",
  "common.reload": "Actualiser",
  "common.signOut": "Déconnexion",
  "common.none": "—",
  "common.unknown": "inconnu",
  "common.error": "L'action a échoué. Réessayez.",
  "common.reason": "Motif",
  "common.cancel": "Annuler",
  "common.confirm": "Confirmer",
  "common.close": "Fermer",
  "common.empty": "Rien à afficher.",

  "login.title": "Connexion opérateur",
  "login.body": "Le numéro de téléphone est l'identité, pas de mot de passe.",
  "login.phone": "Numéro de téléphone",
  "login.send": "Envoyer le code",
  "login.code": "Code de vérification",
  "login.verify": "Vérifier",
  "login.codeSent": "Code envoyé. Il peut arriver par SMS.",
  "login.sendFailed": "Envoi impossible. Réessayez.",
  "login.codeWrong": "Code incorrect ou expiré.",
  "login.roleRefused":
    "Ce compte n'est pas un compte opérateur. La connexion a été refusée sans conserver de session.",

  "nav.queue": "Vérifications",
  "nav.live": "Carte en direct",
  "nav.tariffs": "Tarifs",
  "nav.disputes": "Litiges",
  "nav.audit": "Journal d'audit",
  "nav.metrics": "Indicateurs",
  "nav.directory": "Annuaire",
  "nav.signedInAs": "Connecté : {phone}",

  "queue.title": "File de vérification",
  "queue.empty": "Aucun prestataire en attente.",
  "queue.provider": "Prestataire",
  "queue.class": "Classe",
  "queue.status": "Statut",
  "queue.phone": "Téléphone",
  "queue.documents": "Documents (en attente / acceptés / refusés)",
  "queue.open": "Examiner",
  "queue.detail": "Dossier de {name}",
  "queue.requirement": "Document",
  "queue.requirementState": "État",
  "queue.missing": "Manquant",
  "queue.submitted": "Déposé",
  "queue.viewDoc": "Voir le document",
  "queue.approveDoc": "Accepter",
  "queue.rejectDoc": "Refuser",
  "queue.verify": "Vérifier le prestataire",
  "queue.suspend": "Suspendre",
  "queue.ban": "Bannir",
  "queue.approved": "Le prestataire est vérifié.",
  "queue.suspended": "Prestataire suspendu ; {count} offre(s) annulée(s).",
  "queue.banned": "Prestataire banni ; {count} offre(s) annulée(s).",
  "queue.docApproved": "Document accepté.",
  "queue.docRejected": "Document refusé.",
  "queue.notComplete": "Des documents obligatoires ne sont pas satisfaits : {count}.",

  "state.MISSING": "Manquant",
  "state.NOT_SUBMITTED": "Non déposé",
  "state.AWAITING_REVIEW": "En attente d'étude",
  "state.REJECTED": "Refusé",
  "state.EXPIRY_MISSING": "Date d'expiration manquante",
  "state.EXPIRED": "Expiré",
  "state.SATISFIED": "Accepté",

  "status.PENDING": "En attente",
  "status.VERIFIED": "Vérifié",
  "status.SUSPENDED": "Suspendu",
  "status.BANNED": "Banni",
  "status.DRAFT": "Brouillon",
  "status.PENDING_PRICING": "Calcul du prix",
  "status.AWAITING_CONFIRMATION": "Attente de confirmation",
  "status.SEARCHING": "Recherche d'un prestataire",
  "status.OFFERED": "Offre envoyée",
  "status.ACCEPTED": "Acceptée",
  "status.EN_ROUTE": "En route",
  "status.ARRIVED": "Arrivé",
  "status.LOADING": "Chargement",
  "status.IN_PROGRESS": "En cours",
  "status.DONE": "Terminée",
  "status.CANCELLED": "Annulée",
  "status.DISPUTED": "En litige",
  "status.RESOLVED": "Résolue",

  "providerClass.TOW_TRUCK": "Dépanneuse",
  "providerClass.MOBILE_MECHANIC": "Mécanicien mobile",
  "providerClass.VULCANISATEUR": "Vulcanisateur",
  "providerClass.FUEL_DELIVERY": "Livraison de carburant",

  "live.title": "Carte en direct",
  "live.mapLabel": "Carte des positions des demandes et des prestataires",
  "live.requests": "Demandes actives",
  "live.providers": "Prestataires en ligne",
  "live.noPosition": "Position inconnue",
  "live.generated": "Données de {time}",
  "live.legendRequest": "Demande",
  "live.legendProvider": "Prestataire",
  "live.empty": "Aucune demande active.",

  "tariffs.title": "Tarifs",
  "tariffs.current": "Version en vigueur",
  "tariffs.name": "Nom de la version",
  "tariffs.version": "Version {version}",
  "tariffs.cap": "Plafond dur",
  "tariffs.base": "Prise en charge",
  "tariffs.perKm": "Par km",
  "tariffs.min": "Minimum",
  "tariffs.cancelFee": "Frais d'annulation",
  "tariffs.grace": "Délai de grâce (s)",
  "tariffs.nightBp": "Majoration de nuit (pb)",
  "tariffs.remoteBp": "Majoration zone éloignée (pb)",
  "tariffs.threshold": "Seuil zone éloignée (km)",
  "tariffs.history": "Historique des versions",
  "tariffs.create": "Créer une nouvelle version",
  "tariffs.created": "Version {version} créée ; l'ancienne est close.",
  "tariffs.capError": "Le plafond doit être au moins égal au minimum.",
  "queue.docMissing": "Impossible d’ouvrir le document. Réessayez.",
  "tariffs.moneyHint": "Montants en unités mineures (centimes de dinar).",

  "disputes.title": "Litiges",
  "disputes.empty": "Aucun litige ouvert.",
  "disputes.request": "Demande",
  "disputes.status": "Statut",
  "disputes.stars": "Note",
  "disputes.report": "Signalement du client",
  "disputes.open": "Ouvrir un litige",
  "disputes.resolve": "Résoudre",
  "disputes.opened": "Litige ouvert.",
  "disputes.resolved": "Litige résolu.",

  "audit.title": "Journal d'audit",
  "audit.empty": "Aucune entrée.",
  "audit.when": "Date",
  "audit.actor": "Acteur",
  "audit.action": "Action",
  "audit.entity": "Entité",
  "audit.filterAction": "Filtrer par action",
  "audit.actionExample": "provider.status_changed",
  "audit.more": "Charger la suite",

  "metrics.title": "Indicateurs",
  "metrics.requests": "Demandes par statut",
  "metrics.providers": "Prestataires par statut",
  "metrics.online": "Prestataires en ligne",
  "metrics.openOffers": "Offres ouvertes",
  "metrics.openDisputes": "Litiges ouverts",
  "metrics.reportedRatings": "Signalements clients",
  "metrics.todayRequests": "Demandes créées aujourd'hui",
  "metrics.todayCompleted": "Interventions terminées aujourd'hui",

  "directory.title": "Modération de l'annuaire",
  "directory.empty": "Aucune entrée en attente.",
  "directory.entry": "Fiche",
  "directory.type": "Type",
  "directoryType.MECHANIC": "Mécanicien",
  "directoryType.VULCANISATEUR": "Vulcanisateur",
  "directoryType.FUEL_STATION": "Station-service",
  "directoryType.TOW_PRO": "Dépanneur",
  "directory.wilaya": "Wilaya",
  "directory.approve": "Approuver",
  "directory.reject": "Refuser",
  "directory.duplicate": "Doublon",
  "directory.approved": "Fiche approuvée.",
  "directory.rejected": "Fiche refusée.",
};

const AR: Catalog = {
  "admin.title": "لوحة إدارة RoadHelp DZ",
  "common.loading": "جاري…",
  "common.retry": "عاود",
  "common.reload": "حدّث",
  "common.signOut": "خروج",
  "common.none": "—",
  "common.unknown": "ما نعرفوش",
  "common.error": "ما نجحش الإجراء. عاود المحاولة.",
  "common.reason": "السبب",
  "common.cancel": "إلغاء",
  "common.confirm": "تأكيد",
  "common.close": "إغلاق",
  "common.empty": "ما كاين ما نعرضو.",

  "login.title": "دخول الموظف",
  "login.body": "رقم الهاتف هو الهوية، ما كاينش كلمة سر.",
  "login.phone": "رقم الهاتف",
  "login.send": "أرسل الرمز",
  "login.code": "رمز التحقق",
  "login.verify": "تحقّق",
  "login.codeSent": "تبعث الرمز. يمكن يوصلك عبر SMS.",
  "login.sendFailed": "ما قدرناش نبعثو. عاود.",
  "login.codeWrong": "الرمز خطأ أو انتهت صلاحيتو.",
  "login.roleRefused": "هذا الحساب موش حساب موظف. ترفض الدخول بلا ما نحفظو جلسة.",

  "nav.queue": "التحقق",
  "nav.live": "خريطة مباشرة",
  "nav.tariffs": "التسعيرة",
  "nav.disputes": "النزاعات",
  "nav.audit": "سجل التدقيق",
  "nav.metrics": "المؤشرات",
  "nav.directory": "الدليل",
  "nav.signedInAs": "متصل: {phone}",

  "queue.title": "قائمة التحقق",
  "queue.empty": "ما كاين حتى مزوّد في الانتظار.",
  "queue.provider": "المزوّد",
  "queue.class": "الفئة",
  "queue.status": "الحالة",
  "queue.phone": "الهاتف",
  "queue.documents": "الوثائق (انتظار / مقبولة / مرفوضة)",
  "queue.open": "افتح الملف",
  "queue.detail": "ملف {name}",
  "queue.requirement": "الوثيقة",
  "queue.requirementState": "الحالة",
  "queue.missing": "ناقص",
  "queue.submitted": "مودع",
  "queue.viewDoc": "اعرض الوثيقة",
  "queue.approveDoc": "قبول",
  "queue.rejectDoc": "رفض",
  "queue.verify": "تحقق من المزوّد",
  "queue.suspend": "إيقاف مؤقت",
  "queue.ban": "حظر",
  "queue.approved": "تم التحقق من المزوّد.",
  "queue.suspended": "تم إيقاف المزوّد مؤقتاً؛ أُلغيت {count} عرض.",
  "queue.banned": "تم حظر المزوّد؛ أُلغيت {count} عرض.",
  "queue.docApproved": "تم قبول الوثيقة.",
  "queue.docRejected": "تم رفض الوثيقة.",
  "queue.notComplete": "وثائق إلزامية ما هيش مقبولة: {count}.",

  "state.MISSING": "ناقص",
  "state.NOT_SUBMITTED": "غير مودع",
  "state.AWAITING_REVIEW": "قيد المراجعة",
  "state.REJECTED": "مرفوض",
  "state.EXPIRY_MISSING": "تاريخ الانتهاء ناقص",
  "state.EXPIRED": "منتهي",
  "state.SATISFIED": "مقبول",

  "status.PENDING": "في الانتظار",
  "status.VERIFIED": "متحقَّق",
  "status.SUSPENDED": "موقوف مؤقتاً",
  "status.BANNED": "محظور",
  "status.DRAFT": "مسودة",
  "status.PENDING_PRICING": "حساب الثمن",
  "status.AWAITING_CONFIRMATION": "انتظار تأكيد الزبون",
  "status.SEARCHING": "البحث عن مزوّد",
  "status.OFFERED": "أُرسل العرض",
  "status.ACCEPTED": "مقبولة",
  "status.EN_ROUTE": "في الطريق",
  "status.ARRIVED": "وصل",
  "status.LOADING": "التحميل",
  "status.IN_PROGRESS": "جارية",
  "status.DONE": "كملت",
  "status.CANCELLED": "ملغاة",
  "status.DISPUTED": "في نزاع",
  "status.RESOLVED": "محلولة",

  "providerClass.TOW_TRUCK": "عربة سحب",
  "providerClass.MOBILE_MECHANIC": "ميكانيكي متنقّل",
  "providerClass.VULCANISATEUR": "فولكانيساتور",
  "providerClass.FUEL_DELIVERY": "توصيل بنزين",

  "live.title": "خريطة مباشرة",
  "live.mapLabel": "خريطة مواقع الطلبات والمزوّدين",
  "live.requests": "طلبات نشطة",
  "live.providers": "مزوّدون متصلون",
  "live.noPosition": "الموقع غير معروف",
  "live.generated": "بيانات {time}",
  "live.legendRequest": "طلب",
  "live.legendProvider": "مزوّد",
  "live.empty": "ما كاين حتى طلب نشط.",

  "tariffs.title": "التسعيرة",
  "tariffs.current": "النسخة السارية",
  "tariffs.name": "اسم النسخة",
  "tariffs.version": "النسخة {version}",
  "tariffs.cap": "السقف الأقصى",
  "tariffs.base": "الانطلاق",
  "tariffs.perKm": "لكل كلم",
  "tariffs.min": "الحد الأدنى",
  "tariffs.cancelFee": "غرامة الإلغاء",
  "tariffs.grace": "مهلة السماح (ثانية)",
  "tariffs.nightBp": "زيادة الليل (نقاط أساس)",
  "tariffs.remoteBp": "زيادة المنطقة البعيدة (نقاط أساس)",
  "tariffs.threshold": "حد المنطقة البعيدة (كلم)",
  "tariffs.history": "سجل النسخ",
  "tariffs.create": "أنشئ نسخة جديدة",
  "tariffs.created": "أُنشئت النسخة {version}؛ النسخة القديمة أُغلقت.",
  "tariffs.capError": "السقف لازم يكون أكبر أو يساوي الحد الأدنى.",
  "queue.docMissing": "ما قدرناش نفتحو الوثيقة. عاود.",
  "tariffs.moneyHint": "المبالغ بالوحدات الصغرى (سنتيم دينار).",

  "disputes.title": "النزاعات",
  "disputes.empty": "ما كاين حتى نزاع مفتوح.",
  "disputes.request": "الطلب",
  "disputes.status": "الحالة",
  "disputes.stars": "التقييم",
  "disputes.report": "تبليغ الزبون",
  "disputes.open": "افتح نزاع",
  "disputes.resolve": "حلّ النزاع",
  "disputes.opened": "فتح النزاع.",
  "disputes.resolved": "تحل النزاع.",

  "audit.title": "سجل التدقيق",
  "audit.empty": "ما كاين حتى إدخال.",
  "audit.when": "التاريخ",
  "audit.actor": "الفاعل",
  "audit.action": "الإجراء",
  "audit.entity": "الكيان",
  "audit.filterAction": "صفّي حسب الإجراء",
  "audit.actionExample": "provider.status_changed",
  "audit.more": "حمّل المزيد",

  "metrics.title": "المؤشرات",
  "metrics.requests": "الطلبات حسب الحالة",
  "metrics.providers": "المزوّدون حسب الحالة",
  "metrics.online": "مزوّدون متصلون",
  "metrics.openOffers": "عروض مفتوحة",
  "metrics.openDisputes": "نزاعات مفتوحة",
  "metrics.reportedRatings": "تبليغات الزبائن",
  "metrics.todayRequests": "طلبات أُنشئت اليوم",
  "metrics.todayCompleted": "خدمات كملت اليوم",

  "directory.title": "إشراف الدليل",
  "directory.empty": "ما كاين حتى بطاقة في الانتظار.",
  "directory.entry": "البطاقة",
  "directory.type": "النوع",
  "directoryType.MECHANIC": "ميكانيكي",
  "directoryType.VULCANISATEUR": "فولكانيساتور",
  "directoryType.FUEL_STATION": "محطة وقود",
  "directoryType.TOW_PRO": "سحب احترافي",
  "directory.wilaya": "الولاية",
  "directory.approve": "قبول",
  "directory.reject": "رفض",
  "directory.duplicate": "مكرر",
  "directory.approved": "تم قبول البطاقة.",
  "directory.rejected": "تم رفض البطاقة.",
};

export const MESSAGES: Record<Locale, Catalog> = { fr: FR, ar: AR };

export type MessageValues = Readonly<Record<string, string>>;
export type Translator = (key: string, values?: MessageValues) => string;

const PLACEHOLDER_RE = /\{(\w+)\}/g;

function interpolate(template: string, values: MessageValues): string {
  return template.replace(PLACEHOLDER_RE, (_match, name: string) => {
    const replacement = values[name];
    if (replacement === undefined) {
      throw new Error(`Missing value "${name}" for message template "${template}"`);
    }
    return replacement;
  });
}

/** Build a translator for one locale. Pure, so it is safe to call anywhere. */
export function createTranslator(locale: Locale): Translator {
  const catalog = MESSAGES[locale];
  return (key, values) => {
    const template = catalog[key];
    if (template === undefined) {
      throw new Error(`Unknown message key "${key}" for locale "${locale}"`);
    }
    return values === undefined ? template : interpolate(template, values);
  };
}

export function useMessages(locale: Locale): Translator {
  return createTranslator(locale);
}
