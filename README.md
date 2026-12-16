# جسر صفقات كتابية (safaqat-bridge) — v3.5

Cloudflare Worker + R2 + Firebase Auth (RS256). لا أسرار في الكود؛ الأسرار
تُضبط في بيئة Worker فقط (انظر «التهيئة المطلوبة»).

## نقاط النهاية

### عامة / فهرسة
- `GET /health` — جاهزية، وهل مزود بريد الفواتير مهيأ (بلا قيم أسرار).
- `GET /sitemap.xml` — خريطة ديناميكية: كل الكتب المنشورة والمؤلفين بروابط
  متجر حقيقية (`?p=book&id=` / `?p=author&id=`) + التعاقدات المنشورة +
  صفحات ثابتة، مع `lastmod` حقيقي. تُبنى بصفحات Firestore (300/صفحة).
- `GET /robots.txt` — يمنع مسارات الإدارة/القراءة/الإيصالات/الفواتير.
- `GET /catalog/books.json` — كتالوج خفيف كامل للبحث (حقول بيضاء فقط:
  بلا `ebookKey` ولا بريد مؤلف).
- `GET /contracts` — التعاقدات **المنشورة فقط** بحقول بيضاء (المسودات محجوبة).
- `GET /seo/book/:id` `/seo/author/:id` `/seo/contract/:id` — صفحة قابلة
  للزحف: canonical + OpenGraph + JSON-LD (Book/Offer، Person، NewsArticle)،
  وغير المنشور 404 مع `noindex`.
- `GET /features` — مفاتيح الميزات العامة. الشراء كضيف ملغي دائماً.

### شراء بحساب موثّق فقط (لا ضيف)
- `POST /orders/create` — `{items:[{bookId,qty}], couponCode?, customer:{name,phone,address}}`.
  السعر من `paperPrice` والمخزون من `paperStock` والخصم من الكوبون خادمياً؛
  أي سعر من العميل يُتجاهل. استهلاك الكوبون ذرّي بمعاملة Firestore مع
  `coupon_redemptions/{code}_{uid}` (لا إعادة استخدام لنفس العميل).
  يدعم `Idempotency-Key`. يُصدر فاتورة PDF آلياً ما لم `sendInvoice:false`.
- `POST /subscriptions/order` — `{packageId, couponCode?, ...}`؛ السعر والمدة
  من وثيقة الباقة، ومدة/سعر غير موجبين يُرفضان (لا اشتراك دائم بصفر).
  `paymentMode:"paypal"` في الطلب/الاشتراك يجعل الحالة `pending_payment`
  ويُرفض 403 ما دام مفتاح الدفع الإلكتروني مطفأً؛ الافتراضي دفع عند
  الاستلام (`whatsapp_cod`) خلف مفتاح `payments.cod` المفعّل افتراضياً.

### دفع إلكتروني PayPal — خلف مفتاح `payments.online` (مطفأ افتراضياً)
الإطفاء يرفض الإنشاء والتأكيد خادمياً (403 `FEATURE_DISABLED`)، لا إخفاء
زر فقط. التدفق: أنشئ الطلب/الاشتراك أولاً (مسعّراً خادمياً)، ثم:
- `GET /payments/config` — `{online, cod, provider, mode, currency,
  configured, paypalClientId}`؛ الـClient ID (معرّف عام لا سر) لا يُكشف
  إلا والمفتاح مفعّل والتهيئة كاملة، لتستخدمه مكتبة PayPal JS في المتجر.
- `POST /payments/paypal/create` — `{kind:"order"|"subscription", orderId}`
  بحساب موثّق صاحب الطلب. المبلغ من إجمالي وثيقة الطلب خادمياً (أي مبلغ
  من العميل يُتجاهل)؛ PayPal لا يدعم EGP كعملة معاملة فيُحوَّل للدولار
  بسعر `PAYPAL_EGP_PER_USD` من البيئة. وثيقة دفع واحدة حتمية لكل طلب في
  `payments/{paymentId}`: تكرار الإنشاء يرجع المحاولة القائمة نفسها.
  يرجع `{paymentId, paypalOrderId, approveUrl, amount, currency, egpTotal}`.
- `POST /payments/paypal/capture` — `{kind, orderId, paypalOrderId}` بعد
  موافقة العميل في PayPal. يتحقق خادمياً من حالة الالتقاط `COMPLETED`
  والمبلغ والعملة والربط (`custom_id`) مقابل المتوقع المسجل عند الإنشاء؛
  أي اختلاف يُحيل الدفعة `review_required` ولا يوسم الطلب مدفوعاً. النجاح
  يوسم الطلب `status:"paid"` + `paymentStatus:"paid"` ذرّياً مع وثيقة
  الدفع، ويعيد إصدار الفاتورة. التأكيد المكرر يرجع النتيجة بلا خصم ثانٍ.
- كتابة المدفوعات ووسم «مدفوع» بحساب خدمة Firebase فقط (بدونه 503)،
  حتى لا يُزوَّر الدفع بتوكن عميل. تفعيل الاشتراك بعد الدفع يبقى خطوة
  إدارة/كنترول حالياً، والاسترجاع وWebhook غير منفذين بعد (قبل التشغيل
  الحي: انظر ملف مرحلة 2).

### فاتورة PDF وبريد
- `POST /invoices/email` — `{orderId, kind?: "order"|"subscription"}` لصاحب
  الطلب أو الإدارة. تولّد PDF عربياً (خط Noto Naskh Arabic مضمّن مصغّراً،
  رخصة OFL) بكلام مؤسسي وبيانات تسجيل العميل (الاسم/البريد/الهاتف/العنوان/
  تاريخ إنشاء الحساب)، تحفظه خاصاً في R2 `private/invoices/{uid}/`، وترسله
  مرفقاً لبريد العميل إن هُيئ مزود بريد؛ وإلا ترجع `queued_provider`.
- `GET /invoices/:orderId.pdf` — تحميل لصاحب الطلب أو `orders.view` فقط.

### ملفات وصلاحيات دقيقة
- `POST /upload` — الموظف يحتاج فعل وحدته (مثلاً `books.ebook_file` لملفات
  الكتب، `contracts.create` لصور التعاقدات) لا مجرد كونه موظفاً؛ المفاتيح
  الخشنة القديمة (`books:true`) تُترجم تلقائياً. سقوف حجم وفحص توقيع ملف.
  مجلد `private/receipts` لإيصالات جديدة خاصة بصاحبها.
- `GET /receipts/:uid/:file` — صاحب الإيصال أو `orders.view_receipts` فقط.
- `DELETE /delete` — حذف مقيد بنطاق صلاحية الوحدة + `files.delete` للموظف.
- `GET /admin/stats` `/admin/files` — إدارة أو `storage.view`.
- `POST /admin/features` — تبديل مفتاح ميزة، **للمطور فقط** خادمياً.
- `GET /admin/permissions` — سجل الصلاحيات الدقيقة وصلاحيات المستدعي.
- `GET /read?bookId=&preview=1` — معاينة مقتطعة فعلياً (مرحلة 1، كما هي).

## التهيئة المطلوبة قبل الإنتاج (أسرار بأسمائها فقط)

في Cloudflare Worker ← Settings ← Variables and Secrets:
1. **بريد الفواتير** (أحدهما):
   - `RESEND_API_KEY` (Secret) + `INVOICE_FROM_EMAIL` (مثلاً
     `info@safaqatkitabiya.com` بعد توثيق النطاق لدى المزود بـSPF/DKIM)، أو
   - `MAIL_WEBHOOK_URL` + `MAIL_WEBHOOK_TOKEN` (Secret).
   بدونهما تصدر الفاتورة وتُحفظ ولا تُرسل (`queued_provider`) — لا إرسال وهمي.
2. **حساب خدمة Firebase** (للكتابة المميزة ومنع تجاوز العميل المباشر):
   `FIREBASE_SA_CLIENT_EMAIL` + `FIREBASE_SA_PRIVATE_KEY` (Secret).
   بدونه يكتب الجسر بتوكن العميل، فيبقى منع الكتابة المباشرة رهن قواعد
   Firestore وحدها (انظر `firestore.rules.draft`).
3. **PayPal** (لا تُفعَّل قبل اكتمالها + حساب الخدمة أعلاه):
   - `PAYPAL_CLIENT_ID` + `PAYPAL_CLIENT_SECRET` (Secret) من تطبيق
     developer.paypal.com (Sandbox أولاً للتجربة، ثم Live).
   - `PAYPAL_MODE` = `sandbox` (الافتراضي) أو `live` صراحة عند التشغيل.
   - `PAYPAL_EGP_PER_USD` = سعر تحويل الجنيه للدولار الذي يقرره أحمد
     (رقم عادي لا سر؛ بلا قيمة صالحة يرفض الدفع ولا يخمّن سعراً).
   - اختيارياً `PAYPAL_RETURN_URL` / `PAYPAL_CANCEL_URL` (الافتراضي أصل المتجر).
   تنبيه: فتح حساب PayPal للاستلام والسحب قد يتطلب تحقق هوية/حساباً
   بنكياً حسب البلد، والاستلام غير متاح في كل الدول؛ وPayPal يخصم عمولة
   عن كل عملية. تأكد من أهلية حساب الاستلام قبل قلب المفتاح.
4. متغيرات عادية: `FIREBASE_PROJECT_ID`، `STORE_ORIGIN` (في wrangler.toml).

## ربط الفهرسة بنطاق المتجر (Cloudflare، بلا كود)
الخريطة تعمل الآن على نطاق الجسر وتشير لروابط المتجر. لتقديمها من نطاق
المتجر نفسه أضف Routes على منطقة safaqatkitabiya.com إلى هذا الـWorker:
`safaqatkitabiya.com/sitemap.xml` و`safaqatkitabiya.com/robots.txt`
(واختيارياً `www.` مثلهما)، ثم أرسل الخريطة في Search Console وBing.

## اختبارات
`node --test tests/bridge.test.mjs` — محاكاة Firestore/R2/بريد/PayPal وJWT
حقيقي: sitemap، كتالوج/تعاقدات، تسعير وكوبون ذرّي، اشتراك، دفع PayPal
(رفض والمفتاح مطفأ، تحويل خادمي، منع تكرار، عدم تطابق مبلغ)، فاتورة PDF
وبريد، صلاحيات دقيقة، إيصالات خاصة، مفاتيح ميزات، وانحدار مرحلة 1.
