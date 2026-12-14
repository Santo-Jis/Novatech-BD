const express  = require('express');
const router   = express.Router();
const multer   = require('multer');
const { auth } = require('../middlewares/auth');
const { allowRoles } = require('../middlewares/roleCheck');

const {
    getProducts,
    getProduct,
    createProduct,
    updateProduct,
    adjustStock,
    getStockMovements,
    getProductImages,     // ✅ NEW (ফেজ ২)
    addProductImage,      // ✅ NEW (ফেজ ২)
    deleteProductImage,   // ✅ NEW (ফেজ ২)
    getProductAutocomplete, // ✅ NEW (ফেজ ২, commerce UX)
    getReplaceStats,
    getReplaceRisk,
} = require('../controllers/product.controller');

const {
    downloadTemplate,
    previewImport,
    commitImport
} = require('../controllers/productImport.controller');

const { getProductSuppliers } = require('../controllers/supplierProduct.controller');

// ============================================================
// BULK CSV IMPORT — ফাইল আপলোড (মেমোরিতে, ডিস্কে সেভ হয় না)
// ============================================================
const csvUpload = multer({
    storage: multer.memoryStorage(),
    limits:  { fileSize: 5 * 1024 * 1024 }, // ৫MB — কয়েক হাজার সারির জন্যও যথেষ্ট
    fileFilter: (req, file, cb) => {
        const isCsvExt = /\.csv$/i.test(file.originalname || '');
        if (!isCsvExt) {
            return cb(new Error('শুধু .csv ফাইল আপলোড করা যাবে।'));
        }
        cb(null, true);
    }
});

// ============================================================
// PRODUCT ROUTES
// Base: /api/products
// ============================================================

// ⚠️ Import routes আগে — নাহলে '/:id' এগুলোকে match করে নিতে পারত
// (এখানে path depth আলাদা বলে বাস্তবে সংঘর্ষ নেই, তবু consistency-র জন্য উপরে রাখা হলো)

// CSV টেমপ্লেট ডাউনলোড (Admin)
router.get('/import/template', auth, allowRoles('admin'), downloadTemplate);

// CSV প্রিভিউ — validate করে, কিছু সেভ হয় না (Admin)
router.post('/import/preview', auth, allowRoles('admin'), csvUpload.single('file'), previewImport);

// CSV commit — আসল create/update (Admin)
router.post('/import/commit',  auth, allowRoles('admin'), commitImport);

// পণ্য তালিকা (সব রোল দেখতে পারবে)
router.get('/',     auth, getProducts);

// ✅ NEW (ফেজ ২ — search autocomplete)। ⚠️ '/:id'-এর আগে থাকতে হবে,
// নাহলে Express 'autocomplete'-কে :id হিসেবে ধরে নেবে।
router.get('/autocomplete', auth, getProductAutocomplete);

// ঝুঁকিপূর্ণ গ্যারান্টি-পণ্যের তালিকা (শুধু তথ্য)। ⚠️ '/:id'-এর আগে থাকতে হবে।
router.get('/replace-risk', auth, allowRoles('admin', 'manager'), getReplaceRisk);

// একটি পণ্যের বিস্তারিত
router.get('/:id',  auth, getProduct);

// নতুন পণ্য তৈরি (Admin)
router.post('/',    auth, allowRoles('admin'), createProduct);

// পণ্য আপডেট (Admin)
router.put('/:id',  auth, allowRoles('admin'), updateProduct);

// স্টক ম্যানুয়াল এডজাস্ট (Admin)
router.post('/:id/adjust-stock',
    auth,
    allowRoles('admin'),
    adjustStock
);

// স্টক মুভমেন্ট ইতিহাস
router.get('/:id/movements',
    auth,
    allowRoles('admin', 'manager'),
    getStockMovements
);

// সিস্টেমের হিসাব করা আসল রিপ্লেস হার (শুধু তথ্য)
router.get('/:id/replace-stats',
    auth,
    allowRoles('admin', 'manager'),
    getReplaceStats
);

// এই পণ্য কোন কোন সাপ্লায়ার দেয় — দাম তুলনাসহ (সস্তা আগে)
router.get('/:id/suppliers',
    auth,
    allowRoles('admin', 'manager', 'accountant'),
    getProductSuppliers
);

// ✅ NEW (ফেজ ২ — মাল্টি-ইমেজ গ্যালারি)
router.get('/:id/images',           auth, getProductImages);
router.post('/:id/images',          auth, allowRoles('admin'), addProductImage);
router.delete('/:id/images/:imageId', auth, allowRoles('admin'), deleteProductImage);

module.exports = router;
