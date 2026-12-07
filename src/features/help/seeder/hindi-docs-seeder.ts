import { logger } from "../../../core/logger";
import { HelpAudit } from "../audit/help-audit";
import { HelpCache } from "../cache/help-cache";
import { getHelpCollections } from "../shared/collections";
import { HelpTranslationDoc, TranslationEntityType } from "../shared/types";
import { TranslationService } from "../translations/translation-service";
import { SYSTEM_SEEDER_ACTOR_ID, SYSTEM_SEEDER_ACTOR_NAME } from "./default-docs-seeder";

export interface HindiSeedReport {
    languageCode: "hi";
    languageRegistered: boolean;
    seededCategories: string[];
    seededCommands: string[];
    seededGuides: string[];
    seededTutorials: string[];
    skippedOwnerEditedTranslations: string[];
    skippedUnchangedTranslations: string[];
    skippedMissingBaseEntities: string[];
}

export const HINDI_CATEGORY_TRANSLATIONS: Readonly<
    Record<string, { name: string; description: string }>
> = {
    system: {
        name: "सिस्टम और डायग्नोस्टिक्स",
        description: "लेटेंसी जांच, सेशन टेलीमेट्री, संसाधन अनुकूलन और ओनर नियंत्रण।"
    },
    help: {
        name: "सहायता और कंट्रोल पैनल",
        description: "एकीकृत सहायता केंद्र नेविगेशन, ओनर कंट्रोल पैनल और डॉक्यूमेंटेशन मैनेजर कमांड।"
    },
    ai: {
        name: "AI सहायक और मेमोरी",
        description: "स्वायत्त AI अवे-मोड प्रॉक्सी, दीर्घकालिक मेमोरी, कस्टम पर्सोना और स्टिकर पैक।"
    },
    vault: {
        name: "एन्क्रिप्टेड वॉल्ट",
        description: "व्यक्तिगत नोट्स, मीडिया अटैचमेंट और त्वरित शॉर्टकट सहेजें और पुनः प्राप्त करें।"
    },
    moderation: {
        name: "ग्रुप मॉडरेशन",
        description: "सदस्य मेंशन, डिलीट किए गए अकाउंट की सफाई, एडमिन प्रबंधन, पिन और प्रतिबंध।"
    },
    cleanup_presence: {
        name: "सफाई और उपस्थिति",
        description: "संदेश हटाना, सेल्फ-डिस्ट्रक्ट टाइमर, AFK ऑटो-रिप्लाई, टाइपिंग/ऑनलाइन स्थिति और इनवाइट लिंक।"
    },
    media_fun: {
        name: "मीडिया, स्टिकर और मनोरंजन",
        description: "स्टिकर रूपांतरण, कोट स्टिकर, TTS वॉइस नोट्स, अनुवाद, AI कला और आर्केड गेम्स।"
    },
    automation: {
        name: "संपर्क, शेड्यूल और मिररिंग",
        description: "त्वरित DM उपनाम, प्रोफ़ाइल क्लोनिंग, IST शेड्यूल किए गए कार्य और स्वचालित चैट मिररिंग।"
    }
};

export const HINDI_COMMAND_TRANSLATIONS: Readonly<
    Record<string, { commandName: string; shortDescription: string }>
> = {
    // 1. System & Diagnostics
    ping: {
        commandName: "पिंग और लेटेंसी",
        shortDescription: "कमांड लेटेंसी मापें और सक्रिय सेशन की स्थिति जांचें।"
    },
    id: {
        commandName: "ID निरीक्षण",
        shortDescription: "वर्तमान चैट ID, ऑपरेटर यूज़र ID और रिप्लाई किए गए यूज़र की ID दिखाएं।"
    },
    count: {
        commandName: "चैट काउंटर",
        shortDescription: "कनेक्टेड अकाउंट पर प्राइवेट चैट, ग्रुप, चैनल और बॉट्स की गिनती करें।"
    },
    optimize: {
        commandName: "संसाधन ऑप्टिमाइज़र",
        shortDescription: "मेमोरी क्लीनअप चलाएं और लाइव मेमोरी व CPU उपयोग देखें।"
    },
    speed: {
        commandName: "स्पीड टेलीमेट्री",
        shortDescription: "मापी गई p50, p95 और p99 कमांड निष्पादन लेटेंसी मेट्रिक्स दिखाएं।"
    },
    owner: {
        commandName: "ओनरशिप मैट्रिक्स",
        shortDescription: "समोसा रूट ओनरशिप कॉन्फ़िगरेशन और 2FA एन्क्रिप्शन स्थिति जांचें।"
    },
    ownerpass: {
        commandName: "एन्क्रिप्टेड 2FA वॉल्ट",
        shortDescription: "AES-256-GCM एन्क्रिप्टेड ओनर 2FA पासवर्ड सहेजें, जांचें या हटाएं।"
    },

    // 2. Help & Control Panels
    help: {
        commandName: "समोसा सहायता केंद्र",
        shortDescription: "स्थानीयकृत समोसा सहायता केंद्र खोलें, कमांड, गाइड और इंटरैक्टिव ट्यूटोरियल खोजें।"
    },
    start: {
        commandName: "बॉट डैशबोर्ड",
        shortDescription: "समोसा बॉट का मुख्य मेनू, सेशन लॉगिन और त्वरित लिंक खोलें।"
    },
    panel: {
        commandName: "ओनर कंट्रोल पैनल",
        shortDescription: "रनटाइम मेट्रिक्स, सेशन और डॉक्यूमेंटेशन प्रबंधन के लिए ओनर कंट्रोल पैनल खोलें।"
    },
    docs: {
        commandName: "डॉक्यूमेंटेशन मैनेजर",
        shortDescription: "कमांड, गाइड, अनुवाद और प्रकाशन प्रबंधित करने के लिए डॉक्यूमेंटेशन मैनेजर खोलें।"
    },
    dmui: {
        commandName: "DM /start कस्टमाइज़र",
        shortDescription: "प्राइवेट /start संदेशों के लिए कस्टम स्वागत टेक्स्ट, मीडिया और वेरिएबल सेट करें।"
    },
    cancel: {
        commandName: "सक्रिय इनपुट रद्द करें",
        shortDescription: "बॉट DM में चल रहे किसी भी बहु-चरणीय इंटरैक्टिव कार्य को रद्द करें।"
    },
    faq: {
        commandName: "अक्सर पूछे जाने वाले प्रश्न (FAQ)",
        shortDescription: "समोसा बॉट और यूज़रबॉट के लिए प्रकाशित अक्सर पूछे जाने वाले प्रश्न देखें।"
    },

    // 3. AI Assistant & Memory
    assist: {
        commandName: "AI अवे प्रॉक्सी",
        shortDescription: "स्वायत्त AI अवे-मोड प्रॉक्सी चालू या बंद करें जो आपकी अनुपस्थिति में उत्तर देता है।"
    },
    memory: {
        commandName: "AI दीर्घकालिक मेमोरी",
        shortDescription: "पृथक AI दीर्घकालिक मेमोरी तथ्य जोड़ें, सूची देखें, हटाएं या साफ़ करें।"
    },
    savememory: {
        commandName: "AI पर्सोना निर्देश",
        shortDescription: "समोसा असिस्ट द्वारा उपयोग किए जाने वाले कस्टम AI पर्सोना निर्देश सेट या जांचें।"
    },
    assistpack: {
        commandName: "AI स्टिकर पैक",
        shortDescription: "AI असिस्ट उत्तरों के लिए व्यक्तिगत स्टिकर पैक आयात करें, देखें या हटाएं।"
    },

    // 4. Encrypted Vault
    save: {
        commandName: "वॉल्ट में सहेजें",
        shortDescription: "रिप्लाई किए गए टेक्स्ट नोट या मीडिया अटैचमेंट को अपने व्यक्तिगत वॉल्ट में सहेजें।"
    },
    list: {
        commandName: "वॉल्ट आइटम सूची",
        shortDescription: "अपने व्यक्तिगत वॉल्ट में सहेजे गए सभी नोट और मीडिया कुंजियों की सूची देखें।"
    },
    get: {
        commandName: "वॉल्ट आइटम प्राप्त करें",
        shortDescription: "कुंजी नाम से सहेजा गया वॉल्ट नोट या मीडिया अटैचमेंट निकालें और भेजें।"
    },

    // 5. Group Moderation
    tagall: {
        commandName: "सभी सदस्यों को मेंशन करें",
        shortDescription: "सिंगल-लेटर UTF-16 एंटिटीज़ का उपयोग करके ग्रुप सदस्यों को साफ़ तरीके से मेंशन करें।"
    },
    stop: {
        commandName: "सक्रिय मेंशन लूप रोकें",
        shortDescription: "वर्तमान चैट में चल रहे .tagall मेंशन लूप को तुरंत रोकें।"
    },
    da: {
        commandName: "डिलीट किए गए अकाउंट गिनें",
        shortDescription: "वर्तमान ग्रुप में डिलीट किए गए (घोस्ट) अकाउंट स्कैन करें और गिनें।"
    },
    rda: {
        commandName: "डिलीट किए गए अकाउंट हटाएं",
        shortDescription: "वर्तमान ग्रुप से डिलीट किए गए (घोस्ट) अकाउंट हटाएं।"
    },
    admins: {
        commandName: "चैट एडमिन सूची",
        shortDescription: "वर्तमान चैट के सभी एडमिनिस्ट्रेटर और उनके पदनाम सूचीबद्ध करें।"
    },
    pin: {
        commandName: "रिप्लाई संदेश पिन करें",
        shortDescription: "वर्तमान चैट में रिप्लाई किए गए संदेश को पिन करें (साइलेंट पिन समर्थित)।"
    },
    promote: {
        commandName: "एडमिन प्रमोट करें",
        shortDescription: "रिप्लाई किए गए या निर्दिष्ट यूज़र को टियर प्रीसेट (1/2/3) या कस्टम शीर्षक के साथ एडमिन बनाएं।"
    },
    demote: {
        commandName: "एडमिन पद से हटाएं",
        shortDescription: "रिप्लाई किए गए या निर्दिष्ट यूज़र के एडमिनिस्ट्रेटर अधिकार वापस लें।"
    },
    kick: {
        commandName: "सदस्य को बाहर निकालें",
        shortDescription: "वर्तमान ग्रुप से रिप्लाई किए गए या निर्दिष्ट सदस्य को बाहर निकालें।"
    },
    ban: {
        commandName: "यूज़र को बैन करें",
        shortDescription: "वर्तमान ग्रुप से रिप्लाई किए गए या निर्दिष्ट यूज़र को स्थायी रूप से बैन करें।"
    },
    unban: {
        commandName: "यूज़र का बैन हटाएं",
        shortDescription: "वर्तमान ग्रुप में रिप्लाई किए गए या निर्दिष्ट यूज़र का प्रतिबंध हटाएं।"
    },
    mute: {
        commandName: "यूज़र को म्यूट करें",
        shortDescription: "वर्तमान ग्रुप में रिप्लाई किए गए या निर्दिष्ट यूज़र को संदेश भेजने से रोकें।"
    },
    unmute: {
        commandName: "यूज़र को अनम्यूट करें",
        shortDescription: "म्यूट किए गए यूज़र के संदेश भेजने के अधिकार बहाल करें।"
    },

    // 6. Cleanup & Presence
    d: {
        commandName: "रिप्लाई संदेश हटाएं",
        shortDescription: "रिप्लाई किए गए संदेश और अपने ट्रिगर कमांड दोनों को तुरंत हटाएं।"
    },
    dall: {
        commandName: "थोक संदेश हटाएं",
        shortDescription: "वर्तमान चैट के सबसे हाल के N संदेशों को हटाएं।"
    },
    destruct: {
        commandName: "सेल्फ-डिस्ट्रक्ट संदेश",
        shortDescription: "एक ऐसा संदेश भेजें जो N सेकंड के बाद स्वतः हट जाए।"
    },
    afk: {
        commandName: "AFK ऑटो-रिप्लाई",
        shortDescription: "वैकल्पिक कस्टम कारण के साथ Away-From-Keyboard स्थिति चालू या बंद करें।"
    },
    online: {
        commandName: "हमेशा ऑनलाइन स्थिति",
        shortDescription: "अपने टेलीग्राम अकाउंट की स्थिति लगातार ऑनलाइन चिह्नित रखें।"
    },
    typing: {
        commandName: "निरंतर टाइपिंग संकेतक",
        shortDescription: "वर्तमान चैट में निरंतर टाइपिंग एक्शन सिमुलेट करें।"
    },
    link: {
        commandName: "इनवाइट लिंक निर्यात करें",
        shortDescription: "वर्तमान चैट का इनवाइट लिंक निकालें या सीधे DM के माध्यम से भेजें।"
    },

    // 7. Media, Stickers & Fun
    sticker: {
        commandName: "इमेज को स्टिकर में बदलें",
        shortDescription: "रिप्लाई की गई फ़ोटो या स्थिर इमेज को टेलीग्राम WebP स्टिकर में बदलें।"
    },
    s: {
        commandName: "स्मार्ट वॉल्ट / स्टिकर शॉर्टकट",
        shortDescription: "दोहरा शॉर्टकट: `.s <नाम>` वॉल्ट में सहेजता है; फ़ोटो पर `.s` स्टिकर बनाता है।"
    },
    q: {
        commandName: "कोट स्टिकर",
        shortDescription: "प्रेषक के अवतार और नाम के साथ रिप्लाई किए गए संदेश को कोट स्टिकर बनाएं।"
    },
    say: {
        commandName: "टेक्स्ट-टू-स्पीच वॉइस नोट",
        shortDescription: "इनलाइन या रिप्लाई किए गए टेक्स्ट को टेलीग्राम वॉइस नोट में बदलें।"
    },
    tsay: {
        commandName: "अनुवाद करें और बोलें",
        shortDescription: "टेक्स्ट का लक्षित भाषा में अनुवाद करें और वॉइस नोट के रूप में भेजें।"
    },
    tr: {
        commandName: "टेक्स्ट अनुवाद",
        shortDescription: "रिप्लाई किए गए या इनलाइन टेक्स्ट का अंग्रेज़ी या निर्दिष्ट भाषा में अनुवाद करें।"
    },
    pat: {
        commandName: "एनिमेटेड हेड-पैट",
        shortDescription: "किसी यूज़र को रिप्लाई करते हुए एनिमेटेड हेड-पैट GIF भेजें।"
    },
    draw: {
        commandName: "AI इमेज जनरेटर",
        shortDescription: "वर्णनात्मक टेक्स्ट प्रॉम्प्ट से सीधे AI कलाकृति बनाएं।"
    },
    game: {
        commandName: "आर्केड डाइस और गेम्स",
        shortDescription: "इंटरैक्टिव टेलीग्राम एनिमेटेड डाइस, डार्ट, बास्केटबॉल, फ़ुटबॉल या स्लॉट गेम भेजें।"
    },

    // 8. Contacts, Profile, Tasks & Mirroring
    check: {
        commandName: "समोसा सेशन जांचें",
        shortDescription: "जांचें कि रिप्लाई किए गए यूज़र के पास सक्रिय समोसा सेशन कनेक्टेड है या नहीं।"
    },
    dmsave: {
        commandName: "त्वरित-DM उपनाम सहेजें",
        shortDescription: "तेज़ DM के लिए टेलीग्राम यूज़र ID या यूज़रनेम का संक्षिप्त उपनाम सहेजें।"
    },
    dmsavedlt: {
        commandName: "त्वरित-DM उपनाम हटाएं",
        shortDescription: "सहेजे गए त्वरित-DM उपनाम या लक्षित यूज़र मैपिंग को हटाएं।"
    },
    dmlist: {
        commandName: "त्वरित-DM उपनाम सूची",
        shortDescription: "सहेजे गए सभी त्वरित-DM संपर्क उपनाम दिखाएं।"
    },
    dm: {
        commandName: "त्वरित DM भेजें",
        shortDescription: "सहेजे गए उपनाम या यूज़र ID पर सीधे टेक्स्ट भेजें या रिप्लाई संदेश फ़ॉरवर्ड करें।"
    },
    clone: {
        commandName: "यूज़र प्रोफ़ाइल क्लोन करें",
        shortDescription: "अपनी वर्तमान प्रोफ़ाइल का बैकअप लें और रिप्लाई किए गए यूज़र का नाम, बायो व फ़ोटो क्लोन करें।"
    },
    return: {
        commandName: "मूल प्रोफ़ाइल पुनर्स्थापित करें",
        shortDescription: "अपना मूल बैकअप लिया गया प्रोफ़ाइल नाम, बायो और प्रोफ़ाइल फ़ोटो पुनर्स्थापित करें।"
    },
    set: {
        commandName: "नेटिव टेलीग्राम संदेश शेड्यूल करें",
        shortDescription: "IST (UTC+5:30) दिनांक और समय का उपयोग करके नेटिव टेलीग्राम क्लाउड संदेश शेड्यूल करें।"
    },
    dbset: {
        commandName: "आवर्ती वर्कर कार्य शेड्यूल करें",
        shortDescription: "समोसा के बैकग्राउंड वर्कर द्वारा निष्पादित होने वाला आवर्ती संदेश शेड्यूल करें।"
    },
    tasks: {
        commandName: "शेड्यूल किए गए कार्य सूची",
        shortDescription: "सक्रिय और लंबित शेड्यूल किए गए बैकग्राउंड वर्कर कार्यों की सूची देखें।"
    },
    canceltask: {
        commandName: "शेड्यूल किया गया कार्य रद्द करें",
        shortDescription: "ID द्वारा लंबित शेड्यूल किए गए डेटाबेस वर्कर कार्य को रद्द करें।"
    },
    watch: {
        commandName: "चैट मिररिंग शुरू करें",
        shortDescription: "वर्तमान चैट से आने वाले संदेशों को गंतव्य चैट ID में मिरर करें।"
    },
    unwatch: {
        commandName: "चैट मिररिंग रोकें",
        shortDescription: "वर्तमान या निर्दिष्ट स्रोत चैट ID से संदेशों की मिररिंग रोकें।"
    },
    watchers: {
        commandName: "चैट मिरर नियम सूची",
        shortDescription: "सभी सक्रिय स्रोत-से-गंतव्य चैट मिररिंग नियम दिखाएं।"
    },
    fetch: {
        commandName: "चैट इतिहास बैच फ़ेच करें",
        shortDescription: "स्रोत चैट से हाल के संदेशों को गंतव्य चैट में कॉपी करें।"
    }
};

export const HINDI_GUIDE_TRANSLATIONS: Readonly<
    Record<string, { title: string; intro: string }>
> = {
    getting_started_guide: {
        title: "समोसा बॉट और यूज़रबॉट के साथ शुरुआत",
        intro: "समोसा के दोहरे-प्रीफ़िक्स यूज़रबॉट कमांड, बॉट DM मेनू और सहायता केंद्र का उपयोग करना सीखें।"
    },
    vault_usage_guide: {
        title: "व्यक्तिगत वॉल्ट और स्मार्ट शॉर्टकट गाइड",
        intro: "पुनः प्रयोज्य नोट्स, टेम्पलेट्स और मीडिया अटैचमेंट सुरक्षित रूप से सहेजें और मिलीसेकंड में प्राप्त करें।"
    }
};

export const HINDI_TUTORIAL_TRANSLATIONS: Readonly<
    Record<string, { title: string; summary: string }>
> = {
    samosa_quickstart_tutorial: {
        title: "समोसा त्वरित-प्रारंभ वॉकथ्रू",
        summary: "समोसा प्रीफ़िक्स और सहायता केंद्र खोज का 2-चरणीय इंटरैक्टिव परिचय।"
    }
};

function isOwnerOrAdminEditedTranslation(doc: {
    updatedBy?: string;
}): boolean {
    return Boolean(doc.updatedBy && doc.updatedBy !== SYSTEM_SEEDER_ACTOR_ID);
}

/**
 * Idempotent built-in Hindi ("hi") translation seeder.
 * - Registers Hindi ("hi" / "हिन्दी") in supported languages if not already present
 *   (preserves manual disable/rename changes by Owners).
 * - Seeds Hindi translations for all built-in Help Center categories, commands, guides, and tutorials.
 * - Never overwrites translations edited or created manually by Owners or Documentation Admins.
 * - Leaves untranslated/custom records untouched so English fallback works automatically.
 */
export async function seedHindiTranslations(): Promise<HindiSeedReport> {
    const cols = getHelpCollections();
    const now = new Date();

    const languageRegistered = await TranslationService.ensureSystemLanguage({
        code: "hi",
        name: "Hindi",
        nativeName: "हिन्दी",
        enabled: true,
        isDefault: false
    });

    const report: HindiSeedReport = {
        languageCode: "hi",
        languageRegistered,
        seededCategories: [],
        seededCommands: [],
        seededGuides: [],
        seededTutorials: [],
        skippedOwnerEditedTranslations: [],
        skippedUnchangedTranslations: [],
        skippedMissingBaseEntities: []
    };

    const upsertIfNotOwnerEdited = async (
        entityType: TranslationEntityType,
        entityId: string,
        fields: Record<string, string>,
        targetList: string[]
    ) => {
        const existing = await cols.translations.findOne({
            entityType,
            entityId,
            languageCode: "hi"
        });

        if (existing) {
            if (isOwnerOrAdminEditedTranslation(existing)) {
                report.skippedOwnerEditedTranslations.push(`${entityType}:${entityId}`);
            } else {
                report.skippedUnchangedTranslations.push(`${entityType}:${entityId}`);
            }
            return;
        }

        const doc: HelpTranslationDoc = {
            entityType,
            entityId,
            languageCode: "hi",
            fields,
            complete: true,
            updatedBy: SYSTEM_SEEDER_ACTOR_ID,
            updatedAt: now
        };

        await cols.translations.insertOne(doc);
        targetList.push(entityId);
    };

    // 1. Seed Hindi category translations
    for (const [categoryId, fields] of Object.entries(HINDI_CATEGORY_TRANSLATIONS)) {
        const baseExists = await cols.categories.findOne({
            categoryId,
            status: { $ne: "ARCHIVED" }
        });
        if (!baseExists) {
            report.skippedMissingBaseEntities.push(`category:${categoryId}`);
            continue;
        }
        await upsertIfNotOwnerEdited("category", categoryId, fields, report.seededCategories);
    }

    // 2. Seed Hindi command translations
    for (const [commandKey, fields] of Object.entries(HINDI_COMMAND_TRANSLATIONS)) {
        const baseExists = await cols.commands.findOne({
            commandKey,
            status: { $ne: "ARCHIVED" }
        });
        if (!baseExists) {
            report.skippedMissingBaseEntities.push(`command:${commandKey}`);
            continue;
        }
        await upsertIfNotOwnerEdited("command", commandKey, fields, report.seededCommands);
    }

    // 3. Seed Hindi guide translations
    for (const [guideId, fields] of Object.entries(HINDI_GUIDE_TRANSLATIONS)) {
        const baseExists = await cols.guides.findOne({
            guideId,
            status: { $ne: "ARCHIVED" }
        });
        if (!baseExists) {
            report.skippedMissingBaseEntities.push(`guide:${guideId}`);
            continue;
        }
        await upsertIfNotOwnerEdited("guide", guideId, fields, report.seededGuides);
    }

    // 4. Seed Hindi tutorial translations
    for (const [tutorialId, fields] of Object.entries(HINDI_TUTORIAL_TRANSLATIONS)) {
        const baseExists = await cols.tutorials.findOne({
            tutorialId,
            status: { $ne: "ARCHIVED" }
        });
        if (!baseExists) {
            report.skippedMissingBaseEntities.push(`tutorial:${tutorialId}`);
            continue;
        }
        await upsertIfNotOwnerEdited("tutorial", tutorialId, fields, report.seededTutorials);
    }

    const totalNew =
        report.seededCategories.length +
        report.seededCommands.length +
        report.seededGuides.length +
        report.seededTutorials.length;

    if (totalNew > 0 || languageRegistered) {
        await HelpAudit.record({
            actorId: SYSTEM_SEEDER_ACTOR_ID,
            actorName: SYSTEM_SEEDER_ACTOR_NAME,
            action: "HINDI_TRANSLATIONS_SEEDED",
            entityType: "translation",
            entityId: "hi",
            summary: `Seeded Hindi (hi) translations: ${report.seededCategories.length} categories, ${report.seededCommands.length} commands, ${report.seededGuides.length} guides, ${report.seededTutorials.length} tutorials`
        });
        await HelpCache.bumpPublishedVersion();
    }

    logger.info("help_hindi_seeder", "seed_completed", {
        languageRegistered,
        seededCategories: report.seededCategories.length,
        seededCommands: report.seededCommands.length,
        seededGuides: report.seededGuides.length,
        seededTutorials: report.seededTutorials.length,
        skippedOwnerEditedTranslations: report.skippedOwnerEditedTranslations.length
    });

    return report;
}
