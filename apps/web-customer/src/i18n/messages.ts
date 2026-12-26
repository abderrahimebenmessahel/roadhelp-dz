/**
 * Customer message catalog.
 *
 * Every user-facing string in this app is resolved through here (AGENTS.md §8): Arabic is the
 * primary language and French is secondary, and the wording is deliberately simple Darija-friendly
 * Arabic — the driver reading it is on a roadside, on a phone, possibly in shock. Not Modern Standard
 * Arabic with case endings; the words a person actually uses.
 *
 * The tariff and cancellation rules the server applies return *keys* (`@roadhelp/shared` i18n-keys),
 * and this catalog is where those keys become Arabic and French. The emergency numbers are the one
 * exception: that endpoint returns each label already written in BOTH languages, and the app picks
 * by the active locale (openapi.yaml `EmergencyNumbers`), so a new service needs no app release.
 *
 * `MESSAGES` is typed as `Record<Locale, Record<string, string>>` on purpose — an index signature,
 * not a fixed interface. A fixed interface would let the compiler guarantee the keys exist, and then
 * a key the API adds in Phase 3 would silently fail to render instead of failing loudly at the
 * lookup. The lookup throws; the catalog stays open.
 */

import type { Locale } from "@roadhelp/shared";

/** Arabic first: the primary language of the product (AGENTS.md §8). */
export const DEFAULT_LOCALE: Locale = "ar";

export const MESSAGES: Record<Locale, Record<string, string>> = {
  ar: {
    "app.title": "نجدة الطريق",
    "cta.requestHelp": "طلب المساعدة",

    // ── the session (KL-37) ───────────────────────────────────────────────────────────────────────
    // The phone number IS the identity (ADR-0007), so there is no password field here and never a
    // "create account" link. The wording deliberately does NOT say whether the number is registered:
    // the OTP request answers the same thing either way, and a screen that said "no such account"
    // would hand a caller the one thing the API withholds.
    "auth.title": "الدخول برقم الهاتف",
    "auth.body": "اكتب رقمك و نبعثو لك رمز الدخول. ما كاينش كلمة سر: رقم الهاتف هو الهوية.",
    "auth.phone": "رقم الهاتف",
    "auth.sendCode": "أرسل الرمز",
    "auth.sending": "جاري الإرسال…",
    "auth.sent": "إذا كان هذا الرقم مسجّل، رمز الدخول في الطريق. اكتبو تحت.",
    "auth.code": "رمز التحقق",
    "auth.verify": "تحقّق",
    "auth.verifying": "جاري التحقق…",
    "auth.codeWrong": "الرمز خطأ أو انتهت صلاحيتو. عاود من جديد.",
    "auth.sendFailed": "ما قدرناش نبعثو الرمز. عاود من بعد.",
    "auth.signOut": "خروج",
    "auth.required": "لازم تسجّل الدخول برقمك باش تبعث الطلب.",
    "emergency.title": "أرقام الطوارئ",
    "emergency.protection_civile": "الحماية المدنية",
    "emergency.gendarmerie": "الدرك الوطني",
    "emergency.police": "الشرطة",
    "emergency.samu": "الإسعاف الطبي العاجل",
    "sos.button": "نداء استغاثة",
    "sos.smsBody": "أحتاج إلى مساعدة على الطريق. موقعي: {location}",
    // WHY a second key instead of leaving the placeholder empty: an SMS that ends on "موقعي:" reads
    // as a truncated message. This is the honest pre-geolocation state of the landing shell.
    "sos.locationUnknown": "غير معروف بعد، سأرسل الإحداثيات عند توفّرها",

    // ── the request flow ───────────────────────────────────────────────────────────────────────────
    "flow.step.problem": "شنو المشكل؟",
    "flow.step.vehicle": "نوع العربة",
    "flow.step.location": "وين راك؟",
    "flow.step.destination": "وين تحب تروح؟",
    "flow.step.price": "الثمن",
    "flow.step.confirm": "تأكيد",
    "flow.step.tracking": "تتبّع",
    "flow.step.done": "انتهت",

    "problem.FLAT_TYRE": "عجلة مسطّحة",
    "problem.BATTERY_DEAD": "البطارية ماتت",
    "problem.OUT_OF_FUEL": "نقص البنزين",
    "problem.ACCIDENT": "حادث",
    "problem.ENGINE": "المحرك",
    "problem.LOCKED_OUT": "المفاتيح داخل",
    "problem.OTHER": "شيء آخر",
    "problem.UNKNOWN": "ما نعرفش",

    "vehicle.MOTORBIKE": "موطو",
    "vehicle.CITADINE": "سيارة صغيرة",
    "vehicle.BERLINE": "سيبة (برلين)",
    "vehicle.SUV_4X4": "4×4",
    "vehicle.UTILITAIRE": "سياقة نفع",
    "vehicle.POIDS_LOURD": "كاميون / نقل ثقيل",

    "location.useGps": "استعمل موقعي (GPS)",
    "location.hint": "دقّق على الخريطة باش تحطّ المكان",
    "location.manualLabel": "أو كتب الإحداثيات يدوياً",
    "location.manualSubmit": "استعمل هاذ الإحداثيات",
    "location.manualInvalid": "الإحداثيات ما صحيحة، كتب على الشكل: 36.190, 5.410",
    "location.manual": "حطّ المكان على الخريطة",
    "location.searching": "جاري تحديد الموقع…",
    "location.noGps": "ما قدرناش ناخذو الموقع، حطّ المكان على الخريطة",
    "location.coarse": "الموقع يكون تقريبي باش يحمي خصوصيتك",
    "location.pinned": "المكان: {lat}، {lng}",

    "destination.none": "بلا وجهة (نصلحو هنا)",
    "destination.pin": "حطّ المكان على الخريطة",
    "destination.fuel": "محطة بنزين",
    "destination.mechanic": "ميكانيكي قريب",

    "price.fixed": "الثمن النهائي",
    "price.fixedNote":
      "هذا هو السعر المرجعي المحسوب من التسعيرة. يمكن للسائق أن يقترح أي سعر صحيح بالدينار، وأنت تختار.",
    "price.distance": "المسافة",
    "price.breakdown": "التفصيل",
    "price.confirm": "وافقنا، نبعثوا لميكانيكي",
    "price.capApplied": "الثمن محدود بأقصى ثمن في التسعيرة",

    "proposals.title": "عروض السائقين",
    "proposals.reference": "السعر المرجعي: {price}",
    "proposals.range": "النطاق المفعّل: من {min} إلى {max}",
    "proposals.oneOnly":
      "تنبيه: يمكنك اختيار عرض سائق واحد فقط. بعد اختيارك تُلغى بقية العروض تلقائياً.",
    "proposals.besideReference": "المرجع: {price}",
    "proposals.besideAverage": "متوسط السائقين: {price}",
    "proposals.averageUnavailableShort": "—",
    "proposals.highPriceWarning":
      "سعر مرتفع: يتجاوز الحد التنبيهي مقارنة بالسعر المرجعي أو متوسط أسعار السائقين.",
    "proposals.declineWait": "رفض كل العروض والانتظار",
    "proposals.declineWiden": "رفض كل العروض وتوسيع البحث",
    "proposals.average": "متوسط أسعار السائقين: المتوسط {mean} · الوسيط {median}",
    "proposals.averageUnavailable": "متوسط أسعار السائقين: —",
    "proposals.averagePerKm": "متوسط أسعار السائقين لكل كم: المتوسط {mean} · الوسيط {median}",
    "proposals.budget": "الحد الأقصى لميزانيتك (بالدينار)",
    "proposals.budgetApply": "طبّق الميزانية",
    "proposals.budgetHint": "إن وُجد عرض داخل ميزانيتك، نختار الأقرب وصولاً تلقائياً.",
    "proposals.waiting": "ننتظر عروض السائقين...",
    "proposals.listLabel": "العروض المتاحة",
    "proposals.eta": "الوصول خلال {minutes} دقيقة",
    "proposals.rating": "التقييم {rating}",
    "proposals.newProvider": "سائق جديد",
    "proposals.choose": "اختر هذا العرض",
    "proposals.manage": "متابعة الطلب",
    "proposals.taken": "تم اختيار عرض آخر بالفعل.",

    "price.loading": "جاري حساب الثمن…",

    "tracking.waiting": "قاعدين نلطلّعو عليك لميكانيكي…",
    "tracking.found": "واحد قبل الخدمة",
    "tracking.done": "الخدمة الكملت، شكراً",
    "tracking.eta": "يوصل بعد {minutes} دقيقة تقريباً",
    "tracking.provider": "الميكانيكي",
    "tracking.call": "عيّط",
    "tracking.share": "شارك الرحلة",
    "tracking.shareSms": "نتتبع طلبي في نجدة الطريق: {url}",
    "tracking.cancel": "لغي الطلب",
    "tracking.timeline": "المراحل",
    "tracking.offline": "ما كاينش نت، الطلب محفوظ ويرجع يتبعت منساح",

    // The map's own strings. The fallback does NOT accuse the driver's browser: the map can fail to
    // construct for more than one reason (no WebGL, a policy refusing the worker), and the honest
    // sentence names what still works rather than guessing the cause.
    "map.region": "خريطة المنطقة",
    "map.unavailable": "الخريطة ما تظهرش. الإحداثيات مكتوبة تحت، والطلب يكمل بنفس الطريقة.",

    // The timeline renders the customer's own words, never the database's enum: reading "EN_ROUTE"
    // in Arabic script is the difference between a driver who knows what is happening and one who
    // only knows a word changed. AGENTS.md §8.
    "status.DRAFT": "مسودة",
    "status.PENDING_PRICING": "قاعد نحسبو الثمن",
    "status.AWAITING_CONFIRMATION": "نستنى تأكيدك على الثمن",
    "status.SEARCHING": "قاعدين نلقلبو على ميكانيكي",
    "status.OFFERED": "وصلت عروض السائقين، اختر واحداً",
    "status.ACCEPTED": "ميكانيكي قبل الخدمة",
    "status.EN_ROUTE": "الميكانيكي في الطريق",
    "status.ARRIVED": "الميكانيكي وصل",
    "status.LOADING": "قاعد يحطّ العربية",
    "status.IN_PROGRESS": "الخدمة جارية",
    "status.DONE": "كملت الخدمة",
    "status.CANCELLED": "تلغات",
    "status.DISPUTED": "فيها نزاع، رانا نتيقنو",
    "status.RESOLVED": "تحلت",

    "cancel.title": "تلغي الطلب؟",
    "cancel.free": "اللغاء مجاني هاهو (قبل ما يبدا الميكانيكي)",
    "cancel.fee": "اللغاء يتكلّف {fee} حسب التسعيرة",
    "cancel.confirm": "نعم، لغي",
    "cancel.keep": "لا، خلّي",

    "rate.title": "كيفاش كانت الخدمة؟",
    "rate.stars": "التقييم",
    "rate.report": "تبليغ مشكل",
    "rate.submit": "تأكيد",
    "rate.thanks": "شكراً على تقييمك",

    "queue.count": "{count} طلب محتاج يتبعت",
    "queue.retry": "عاود الإرسال",
    "queue.retrying": "جاري الإرسال…",
    "queue.sent": "تبعث الطلب",
    "queue.keep": "الطلبات المحفوظة تشتغل بلا نت",

    "offline.title": "ما كاينش نت",
    "offline.body": "التطبيق يخدم بلا نت: الطلبات المحفوظة تتبعت أوتوماتيك أو ما يرجع النت.",
    "offline.sos": "نداء الاستغاثة يخدم بلا نت (مكالمة و SMS)",

    "error.generic": "صار مشكل. عاود من بعد.",
    "error.retry": "عاود",

    // ── the public trip page (KL-40) ──────────────────────────────────────────────────────────────
    // The recipient has NO account: the sentence must say what happened without asking them to log
    // in, and without telling a token-walker which of their guesses landed.
    "trip.title": "تتبّع الرحلة",
    "trip.provider": "الخدمة",
    "trip.providerUnknown": "ما تعيّنش بعد",
    "trip.vehicle": "نوع الخدمة",
    "trip.vehicleUnknown": "ما تعيّنش بعد",
    "trip.eta": "يوصل بعد",
    "trip.etaMinutes": "حوالي {minutes} دقيقة",
    "trip.etaUnknown": "ما عرفناش بعد",
    "trip.noPosition": "موقع الميكانيكي غير متوفّر بعد.",
    "trip.refresh": "حدّث",
    "trip.failed": "ما قدرناش نقراو الرحلة. عاود المحاولة.",
    "trip.retry": "عاود المحاولة",
    "trip.stale": "آخر تحديث ما نجحش. اللي تشوفه هو آخر حالة معروفة.",
    "trip.expired": "هذا الرابط ما عادش صالح.",
    "trip.expiredBody":
      "الروابط تتبعت من التطبيق و تنتهي بعد أربع ساعات. إذا كنت اللي طلبت الخدمة، تتبع الطلب من التطبيق.",
    "trip.privacy":
      "هذه الصفحة تبيّن حالة الرحلة و موقع تقريبي، بلا رقم الهاتف و بلا العنوان الكامل.",

    // What the provider does, for the trip page and the provider app. Not the vehicle classes: a
    // remorqueuse is a service, not a car, and the two lists are different questions.
    "providerClass.TOW_TRUCK": "عربة سحب",
    "providerClass.MOBILE_MECHANIC": "ميكانيكي متنقّل",
    "providerClass.VULCANISATEUR": "فولكانيساتور",
    "providerClass.FUEL_DELIVERY": "توصيل بنزين",
    "common.next": "الخطوة التالية",
    "common.back": "رجوع",
    "common.close": "غلق",
    "common.loading": "جاري…",
  },
  fr: {
    "app.title": "RoadHelp DZ",
    "cta.requestHelp": "Demander de l'aide",

    // ── la session (KL-37) ────────────────────────────────────────────────────────────────────────
    "auth.title": "Connexion par numéro de téléphone",
    "auth.body":
      "Entrez votre numéro, nous envoyons un code. Pas de mot de passe : le numéro est l'identité.",
    "auth.phone": "Numéro de téléphone",
    "auth.sendCode": "Envoyer le code",
    "auth.sending": "Envoi en cours…",
    "auth.sent": "Si ce numéro a un compte, le code arrive. Saisissez-le ci-dessous.",
    "auth.code": "Code de vérification",
    "auth.verify": "Vérifier",
    "auth.verifying": "Vérification…",
    "auth.codeWrong": "Code incorrect ou expiré. Réessayez.",
    "auth.sendFailed": "Envoi impossible. Réessayez.",
    "auth.signOut": "Déconnexion",
    "auth.required": "Connectez-vous avec votre numéro pour envoyer la demande.",
    "emergency.title": "Numéros d'urgence",
    "emergency.protection_civile": "Protection civile",
    "emergency.gendarmerie": "Gendarmerie nationale",
    "emergency.police": "Police",
    "emergency.samu": "SAMU",
    "sos.button": "Alerte SOS",
    "sos.smsBody": "J'ai besoin d'aide sur la route. Ma position : {location}",
    "sos.locationUnknown": "inconnue, j'enverrai les coordonnées dès que possible",

    "flow.step.problem": "Quel est le problème ?",
    "flow.step.vehicle": "Type de véhicule",
    "flow.step.location": "Où êtes-vous ?",
    "flow.step.destination": "Où allez-vous ?",
    "flow.step.price": "Le prix",
    "flow.step.confirm": "Confirmation",
    "flow.step.tracking": "Suivi",
    "flow.step.done": "Terminé",

    "problem.FLAT_TYRE": "Pneu crevé",
    "problem.BATTERY_DEAD": "Batterie à plat",
    "problem.OUT_OF_FUEL": "Panne d'essence",
    "problem.ACCIDENT": "Accident",
    "problem.ENGINE": "Moteur",
    "problem.LOCKED_OUT": "Clés à l'intérieur",
    "problem.OTHER": "Autre chose",
    "problem.UNKNOWN": "Je ne sais pas",

    "vehicle.MOTORBIKE": "Moto",
    "vehicle.CITADINE": "Citadine",
    "vehicle.BERLINE": "Berline",
    "vehicle.SUV_4X4": "4×4",
    "vehicle.UTILITAIRE": "Utilitaire",
    "vehicle.POIDS_LOURD": "Camion / poids lourd",

    "location.useGps": "Utiliser ma position (GPS)",
    "location.hint": "Touchez la carte pour placer le lieu",
    "location.manualLabel": "Ou saisissez les coordonnées",
    "location.manualSubmit": "Utiliser ces coordonnées",
    "location.manualInvalid": "Coordonnées invalides, format attendu : 36.190, 5.410",
    "location.manual": "Placer le lieu sur la carte",
    "location.searching": "Recherche de la position…",
    "location.noGps": "Position indisponible, placez le lieu sur la carte",
    "location.coarse": "La position est approximative, pour protéger votre vie privée",
    "location.pinned": "Lieu : {lat}, {lng}",

    "destination.none": "Sans destination (réparation sur place)",
    "destination.pin": "Placer le lieu sur la carte",
    "destination.fuel": "Station-service",
    "destination.mechanic": "Mécanicien à proximité",

    "price.fixed": "Le prix final",
    "price.fixedNote":
      "Ceci est le prix de référence calculé par le tarif. Le chauffeur peut proposer tout prix entier positif en dinars, et vous choisissez.",
    "price.distance": "La distance",
    "price.breakdown": "Le détail",
    "price.confirm": "Je confirme, envoyez un mécanicien",
    "price.capApplied": "Le prix est plafonné par le tarif",

    "proposals.title": "Propositions des chauffeurs",
    "proposals.reference": "Prix de référence : {price}",
    "proposals.range": "Fourchette activée : de {min} à {max}",
    "proposals.oneOnly":
      "Attention : vous ne pouvez choisir qu'une seule proposition. Les autres sont annulées dès votre choix.",
    "proposals.besideReference": "Référence : {price}",
    "proposals.besideAverage": "Moyenne des chauffeurs : {price}",
    "proposals.averageUnavailableShort": "—",
    "proposals.highPriceWarning":
      "Prix élevé : dépasse le seuil d'alerte par rapport au prix de référence ou à la moyenne des chauffeurs.",
    "proposals.declineWait": "Refuser toutes et attendre",
    "proposals.declineWiden": "Refuser toutes et élargir la recherche",
    "proposals.average": "Moyenne des chauffeurs : moyenne {mean} · médiane {median}",
    "proposals.averageUnavailable": "Moyenne des chauffeurs : —",
    "proposals.averagePerKm": "Moyenne des chauffeurs par km : moyenne {mean} · médiane {median}",
    "proposals.budget": "Votre budget maximum (en dinars)",
    "proposals.budgetApply": "Appliquer le budget",
    "proposals.budgetHint":
      "Si une proposition rentre dans votre budget, la plus proche arrive automatiquement.",
    "proposals.waiting": "En attente des propositions des chauffeurs...",
    "proposals.listLabel": "Propositions disponibles",
    "proposals.eta": "Arrivée dans {minutes} min",
    "proposals.rating": "Note {rating}",
    "proposals.newProvider": "Nouveau chauffeur",
    "proposals.choose": "Choisir cette proposition",
    "proposals.manage": "Suivre la demande",
    "proposals.taken": "Une autre proposition a déjà été choisie.",

    "price.loading": "Calcul du prix…",

    "tracking.waiting": "Nous cherchons un mécanicien…",
    "tracking.found": "Un mécanicien a accepté",
    "tracking.done": "Le service est terminé, merci",
    "tracking.eta": "Arrivée dans environ {minutes} minutes",
    "tracking.provider": "Le mécanicien",
    "tracking.call": "Appeler",
    "tracking.share": "Partager le trajet",
    "tracking.shareSms": "Suivi de ma demande RoadHelp DZ : {url}",
    "tracking.cancel": "Annuler la demande",
    "tracking.timeline": "Les étapes",
    "tracking.offline": "Pas de réseau, la demande est gardée et sera envoyée",

    // Les chaînes de la carte. Le repli n'accuse pas le navigateur du conducteur : la carte peut
    // échouer à se construire pour plusieurs raisons (pas de WebGL, une politique refusant le
    // worker), et la phrase honnête dit ce qui marche encore.
    "map.region": "Carte de la région",
    "map.unavailable":
      "La carte ne s'affiche pas. Les coordonnées restent affichées ci-dessous et la demande fonctionne de la même manière.",

    // Le calendrier affiche les mots du client, jamais l'enum de la base de données (AGENTS.md §8).
    "status.DRAFT": "Brouillon",
    "status.PENDING_PRICING": "Calcul du prix",
    "status.AWAITING_CONFIRMATION": "En attente de votre confirmation",
    "status.SEARCHING": "Recherche d'un dépanneur",
    "status.OFFERED": "Des propositions sont arrivées, choisissez-en une",
    "status.ACCEPTED": "Dépanneur assigné",
    "status.EN_ROUTE": "Le dépanneur est en route",
    "status.ARRIVED": "Le dépanneur est arrivé",
    "status.LOADING": "Chargement du véhicule",
    "status.IN_PROGRESS": "Intervention en cours",
    "status.DONE": "Intervention terminée",
    "status.CANCELLED": "Annulée",
    "status.DISPUTED": "En litige, nous vérifions",
    "status.RESOLVED": "Résolue",

    "cancel.title": "Annuler la demande ?",
    "cancel.free": "L'annulation est gratuite maintenant (avant le départ du mécanicien)",
    "cancel.fee": "L'annulation coûte {fee} selon le tarif",
    "cancel.confirm": "Oui, annuler",
    "cancel.keep": "Non, garder",

    "rate.title": "Comment s'est passé le service ?",
    "rate.stars": "La note",
    "rate.report": "Signaler un problème",
    "rate.submit": "Envoyer",
    "rate.thanks": "Merci pour votre note",

    "queue.count": "{count} demande(s) à envoyer",
    "queue.retry": "Renvoyer",
    "queue.retrying": "Envoi en cours…",
    "queue.sent": "Demande envoyée",
    "queue.keep": "Les demandes gardées marchent sans réseau",

    "offline.title": "Pas de réseau",
    "offline.body":
      "L'application marche sans réseau : les demandes gardées partent automatiquement.",
    "offline.sos": "Le SOS marche sans réseau (appel et SMS)",

    "error.generic": "Un problème est survenu. Réessayez plus tard.",
    "error.retry": "Réessayer",

    // ── la page publique de suivi (KL-40) ─────────────────────────────────────────────────────────
    "trip.title": "Suivi de l'intervention",
    "trip.provider": "Prestataire",
    "trip.providerUnknown": "Pas encore assigné",
    "trip.vehicle": "Type de service",
    "trip.vehicleUnknown": "Pas encore assigné",
    "trip.eta": "Arrive dans",
    "trip.etaMinutes": "environ {minutes} minutes",
    "trip.etaUnknown": "pas encore connu",
    "trip.noPosition": "Position du dépanneur pas encore disponible.",
    "trip.refresh": "Actualiser",
    "trip.failed": "Impossible de lire le suivi. Réessayez.",
    "trip.retry": "Réessayer",
    "trip.stale": "La dernière mise à jour a échoué. Affichage du dernier état connu.",
    "trip.expired": "Ce lien n'est plus valide.",
    "trip.expiredBody":
      "Les liens expirent quatre heures après leur création. Si vous avez demandé l'intervention, suivez-la depuis l'application.",
    "trip.privacy":
      "Cette page montre l'état de l'intervention et une position approximative — sans numéro de téléphone ni adresse complète.",
    "providerClass.TOW_TRUCK": "Dépanneuse",
    "providerClass.MOBILE_MECHANIC": "Mécanicien mobile",
    "providerClass.VULCANISATEUR": "Vulcanisateur",
    "providerClass.FUEL_DELIVERY": "Livraison de carburant",

    "common.next": "Continuer",
    "common.back": "Retour",
    "common.close": "Fermer",
    "common.loading": "Chargement…",
  },
};

/** `{placeholder}` values for a message. */
export type MessageValues = Readonly<Record<string, string>>;

export type Translator = (key: string, values?: MessageValues) => string;

const PLACEHOLDER_RE = /\{(\w+)\}/g;

function interpolate(template: string, values: MessageValues): string {
  return template.replace(PLACEHOLDER_RE, (_match, name: string) => {
    const replacement = values[name];
    // A missing value would drop the location out of an SMS without anyone noticing, so it throws.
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
      // Fail loudly rather than render the raw key: a driver reading "sos.smsBody" on an SOS button
      // is worse than a visible crash in a place we can fix.
      throw new Error(`Unknown message key "${key}" for locale "${locale}"`);
    }
    return values === undefined ? template : interpolate(template, values);
  };
}

/**
 * Resolve every display string in a component.
 *
 * Named `use*` for symmetry with the React hooks it is used next to, but it holds no state and
 * subscribes to nothing: the catalog is a module constant, so the same call works in a render, in an
 * event handler and in a unit test without a renderer.
 */
export function useMessages(locale: Locale): Translator {
  return createTranslator(locale);
}
