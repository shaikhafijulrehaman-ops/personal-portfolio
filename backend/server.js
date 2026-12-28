const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { createClient } = require('@supabase/supabase-js');

// Initialize Supabase Clients
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error("CRITICAL ERROR: Supabase environment variables (SUPABASE_URL, SUPABASE_KEY, SUPABASE_SERVICE_ROLE_KEY) are missing!");
    throw new Error("Missing Supabase configuration");
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, clientOptions);
function authClient() {
    return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY, clientOptions).auth;
}
const supabaseAdmin = supabase;

console.log("Supabase Admin client initialized successfully!");

// Initialize Cloudinary
const cloudinary = require('cloudinary').v2;

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

console.log("Cloudinary client initialized successfully!");

// Helper to upload file buffer to Cloudinary
const uploadFromBuffer = (fileBuffer, options = {}) => {
    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(options, (error, result) => {
            if (error) return reject(error);
            resolve(result);
        });
        uploadStream.end(fileBuffer);
    });
};

// Helper to get resource type based on filename extension
function getCloudinaryResourceType(filename) {
    if (!filename) return 'image';
    const ext = filename.split('.').pop().toLowerCase();
    if (['mp4', 'webm', 'ogg', 'mov'].includes(ext)) {
        return 'video';
    }
    if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico'].includes(ext)) {
        return 'image';
    }
    return 'raw';
}

// Helper to construct public_id from folder and name
function getCloudinaryPublicId(folder, name) {
    // Strip extension for Cloudinary public_id
    const ext = path.extname(name);
    const baseName = path.basename(name, ext);
    const folderPath = folder ? `portfolio/${folder}` : 'portfolio';
    return `${folderPath}/${baseName}`;
}



const app = express();
const PORT = process.env.PORT || 8000;

// Middleware
app.use(cors());
app.use(express.json({ limit: '4mb' }));

// Backward Compatibility and Read-Only Stripping Middleware
app.use((req, res, next) => {
    // 1. Strip read-only columns from request body for write actions
    if (req.body && typeof req.body === 'object') {
        // Strip _id to prevent Supabase column errors
        delete req.body._id;
        
        // Strip other read-only database-generated fields if not system overrides
        if (req.method === 'PUT' || req.method === 'PATCH') {
            delete req.body.id;
            delete req.body.created_at;
            delete req.body.updated_at;
        }
    }

    // 2. Intercept response JSON to map UUID "id" to Mongoose style "_id"
    const originalJson = res.json;
    res.json = function (data) {
        if (req.path !== '/api/admin/export' && data && typeof data === 'object') {
            const addUnderscoreId = (obj) => {
                if (obj && typeof obj === 'object') {
                    if (obj.id && !obj._id) {
                        obj._id = obj.id;
                    }
                    for (const key in obj) {
                        if (Object.prototype.hasOwnProperty.call(obj, key)) {
                            if (Array.isArray(obj[key])) {
                                obj[key].forEach(addUnderscoreId);
                            } else if (obj[key] && typeof obj[key] === 'object') {
                                addUnderscoreId(obj[key]);
                            }
                        }
                    }
                }
            };
            addUnderscoreId(data);
        }
        return originalJson.call(this, data);
    };

    next();
});

// Multer Storage Configuration (In-Memory for Supabase uploads)
const storage = multer.memoryStorage();
const upload = multer({ storage: storage });

// Helper to log administrative actions
async function logActivity(action, details, req) {
    try {
        const ip_address = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
        await supabaseAdmin.from('activity_log').insert({
            action,
            details,
            ip_address
        });
    } catch (e) {
        console.error("Failed to log activity:", e.message);
    }
}

// Authentication Token Validation Middleware
async function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Access token missing' });

    try {
        const { data: { user }, error } = await authClient().getUser(token);
        if (error || !user) {
            return res.status(403).json({ error: 'Token invalid or expired' });
        }
        
        // Fetch admin user settings
        const { data: adminUser } = await supabaseAdmin
            .from('admin_users')
            .select('*')
            .eq('id', user.id)
            .single();

        if (!adminUser) return res.status(403).json({ error: 'Admin access required' });
        req.user = {
            id: user.id,
            email: user.email,
            username: adminUser ? adminUser.username : user.email.split('@')[0],
            session_timeout: adminUser ? adminUser.session_timeout : 30
        };
        next();
    } catch (err) {
        res.status(500).json({ error: 'Authentication check failed: ' + err.message });
    }
}

// Helper to get or create settings rows
async function getSettingsValue(key, defaultValue = {}) {
    const { data, error } = await supabaseAdmin.from('settings').select('value').eq('key', key).maybeSingle();
    if (error) throw error;
    return data ? data.value : defaultValue;
}

async function setSettingsValue(key, value) {
    await supabaseAdmin.from('settings').upsert({ key, value }, { onConflict: 'key' }).throwOnError();
}

// ==========================================
// AUTHENTICATION ROUTES
// ==========================================

// POST Admin Login
app.post('/api/auth/login', async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
        return res.status(400).json({ error: 'Username and password required' });
    }

    try {
        let userEmail = username;

        // If the username is not an email, lookup email from admin_users table
        if (!username.includes('@')) {
            const { data: admin } = await supabaseAdmin
                .from('admin_users')
                .select('recovery_email')
                .eq('username', username)
                .single();

            if (!admin) {
                return res.status(401).json({ error: 'Invalid username credentials' });
            }
            userEmail = admin.recovery_email;
        }

        // Authenticate with Supabase Auth
        const { data, error } = await authClient().signInWithPassword({
            email: userEmail,
            password
        });

        if (error) {
            return res.status(401).json({ error: error.message });
        }

        const { data: member, error: lookupError } = await supabaseAdmin.from('admin_users')
            .select('id').eq('id', data.user.id).maybeSingle();
        if (lookupError) throw lookupError;
        if (!member) return res.status(403).json({ error: 'Admin access required' });
        await logActivity('Login', `Administrator logged in: ${username}`, req);
        res.json({ token: data.session.access_token });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// GET Current User Profile
app.get('/api/auth/me', authenticateToken, (req, res) => {
    res.json(req.user);
});

// GET Admin Profile Settings
app.get('/api/admin/settings', authenticateToken, async (req, res) => {
    try {
        const { data: profile } = await supabaseAdmin.from('profiles').select('*').eq('id', req.user.id).single();
        const { data: admin } = await supabaseAdmin.from('admin_users').select('*').eq('id', req.user.id).single();
        
        res.json({
            username: admin ? admin.username : req.user.username,
            recovery_email: req.user.email,
            session_timeout: admin ? admin.session_timeout : 30,
            profile_name: profile ? profile.profile_name : '',
            profile_image_url: profile ? profile.profile_image_url : '',
            theme: profile ? profile.theme : 'dark'
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST Update Admin Settings
app.post('/api/admin/settings', authenticateToken, async (req, res) => {
    const { username, password, recovery_email, session_timeout, profile_name, profile_image_url, theme } = req.body;
    
    try {
        // Update admin_users record
        await supabaseAdmin.from('admin_users').upsert({
            id: req.user.id,
            username: username || req.user.username,
            recovery_email: recovery_email || req.user.email,
            session_timeout: session_timeout || 30
        }).throwOnError();

        if (profile_name !== undefined || profile_image_url !== undefined || theme !== undefined) await supabaseAdmin.from('profiles').upsert({
            id: req.user.id,
            profile_name: profile_name || '',
            profile_image_url: profile_image_url || '',
            theme: theme || 'dark'
        }).throwOnError();

        // Update password if provided
        if (password) {
            const { error: pwdErr } = await supabaseAdmin.auth.admin.updateUserById(req.user.id, {
                password: password
            });
            if (pwdErr) throw pwdErr;
        }

        // Update email in Auth if recovery_email is modified
        if (recovery_email && recovery_email !== req.user.email) {
            const { error: emailErr } = await supabaseAdmin.auth.admin.updateUserById(req.user.id, {
                email: recovery_email
            });
            if (emailErr) throw emailErr;
        }

        await logActivity('AdminSettings', 'Updated admin profile and security configurations', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST Logout
app.post('/api/admin/logout-all', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabaseAdmin.auth.admin.signOut(req.headers.authorization.split(' ')[1], 'global');
        if (error) throw error;
        await logActivity('Login', 'Logged out session', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// GET Activity Log
app.get('/api/admin/activity', authenticateToken, async (req, res) => {
    try {
        const { data, error } = await supabaseAdmin
            .from('activity_log')
            .select('*')
            .order('timestamp', { ascending: false })
            .limit(100);
            
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// OPTIMIZATION: COMBINED PORTFOLIO ALL DATA ENDPOINT
// ==========================================
app.get('/api/portfolio/all', async (req, res) => {
    try {
        const [
            hero,
            about,
            skills,
            projects,
            timeline,
            certificates,
            contact,
            socials,
            seo,
            settings,
            backgrounds
        ] = await Promise.all([
            supabase.from('hero').select('*').limit(1).maybeSingle(),
            supabase.from('about').select('*').limit(1).maybeSingle(),
            supabase.from('skills').select('*').order('display_order', { ascending: true }),
            supabase.from('projects').select('*').order('display_order', { ascending: true }),
            supabase.from('timeline').select('*').order('display_order', { ascending: true }),
            supabase.from('certificates').select('*').order('display_order', { ascending: true }),
            supabase.from('contact_settings').select('*').limit(1).maybeSingle(),
            supabase.from('social_links').select('*').limit(1).maybeSingle(),
            supabase.from('seo_settings').select('*').limit(1).maybeSingle(),
            getSettingsValue('website_settings', { portfolio_favicon_url: '', uxi_favicon_url: '', admin_favicon_url: '' }),
            supabase.from('settings').select('value').eq('key', 'background_settings').maybeSingle()
        ]);

        const failed = [hero, about, skills, projects, timeline, certificates, contact, socials, seo, backgrounds].find(result => result.error);
        if (failed) throw failed.error;
        res.json({
            hero: hero.data || null,
            about: about.data || null,
            skills: skills.data || [],
            projects: projects.data || [],
            timeline: timeline.data || [],
            certificates: certificates.data || [],
            contact: contact.data || null,
            socials: socials.data || null,
            seo: seo.data || null,
            settings: settings,
            backgrounds: backgrounds.data ? backgrounds.data.value : null
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: HERO SECTION
// ==========================================
app.get('/api/hero', async (req, res) => {
    try {
        let { data, error } = await supabase.from('hero').select('*').limit(1).single();
        if (error || !data) {
            // Seed a default row if none exists
            const defaultHero = {
                name: 'Shaik Hafijulrehaman',
                tagline: 'AI/ML Student | Full Stack Web Developer | Co-Founder @ UXI',
                description: 'I am a passionate Artificial Intelligence & Machine Learning student with a strong interest in Full Stack Development, AI Applications, and building scalable digital solutions.',
                resume_url: 'resume.pdf',
                avatar_url: 'images/removed_bg_hafi.png',
                background_url: '',
                background_type: 'image',
                video_path: ''
            };
            const { data: inserted } = await supabaseAdmin.from('hero').insert(defaultHero).select().single();
            data = inserted;
        }
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/hero', authenticateToken, async (req, res) => {
    try {
        const { data: existing } = await supabase.from('hero').select('id').limit(1).single();
        let query;
        if (existing) {
            query = supabase.from('hero').update(req.body).eq('id', existing.id);
        } else {
            query = supabase.from('hero').insert(req.body);
        }
        const { error } = await query;
        if (error) throw error;
        await logActivity('Hero', 'Updated Hero section stats details', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: ABOUT SECTION
// ==========================================
app.get('/api/about', async (req, res) => {
    try {
        let { data, error } = await supabase.from('about').select('*').limit(1).single();
        if (error || !data) {
            const defaultAbout = {
                title: 'About Me',
                description: 'I am currently pursuing B.Tech in Artificial Intelligence & Machine Learning...',
                college: 'DVR & Dr. HS MIC College of Technology',
                degree: 'B.Tech',
                current_year: '3rd Year',
                cgpa: 8.8,
                location: 'Vijayawada, Andhra Pradesh, India',
                email: 'shaikhafizulrehaman@gmail.com',
                phone: '+91 9959593027',
                image_url: 'images/removed_bg_hafi.png'
            };
            const { data: inserted } = await supabaseAdmin.from('about').insert(defaultAbout).select().single();
            data = inserted;
        }
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/about', authenticateToken, async (req, res) => {
    try {
        const { data: existing } = await supabase.from('about').select('id').limit(1).single();
        let query;
        if (existing) {
            query = supabase.from('about').update(req.body).eq('id', existing.id);
        } else {
            query = supabase.from('about').insert(req.body);
        }
        const { error } = await query;
        if (error) throw error;
        await logActivity('About', 'Updated About section content', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: SKILLS SECTION
// ==========================================
app.get('/api/skills', async (req, res) => {
    try {
        const { data, error } = await supabase.from('skills').select('*').order('display_order', { ascending: true });
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/skills/:id', async (req, res) => {
    try {
        const { data, error } = await supabase.from('skills').select('*').eq('id', req.params.id).single();
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/skills', authenticateToken, async (req, res) => {
    try {
        const { data, error } = await supabase.from('skills').insert(req.body).select('id').single();
        if (error) throw error;
        await logActivity('Skills', `Added skill: ${req.body.name}`, req);
        res.json({ success: true, id: data.id });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/skills/reorder', authenticateToken, async (req, res) => {
    const orders = req.body.orders ?? req.body;
    if (!Array.isArray(orders)) return res.status(400).json({ error: 'Expected ordered IDs' });
    try {
        for (const [index, id] of orders.entries()) {
            await supabase.from('skills').update({ display_order: index }).eq('id', id).throwOnError();
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/skills/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('skills').update(req.body).eq('id', req.params.id);
        if (error) throw error;
        await logActivity('Skills', `Updated skill ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/skills/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('skills').delete().eq('id', req.params.id);
        if (error) throw error;
        await logActivity('Skills', `Deleted skill ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: PROJECTS SECTION
// ==========================================
app.get('/api/projects', async (req, res) => {
    try {
        const { data, error } = await supabase.from('projects').select('*').order('display_order', { ascending: true });
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/projects/:id', async (req, res) => {
    try {
        const { data, error } = await supabase.from('projects').select('*').eq('id', req.params.id).single();
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/projects', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('projects').insert(req.body);
        if (error) throw error;
        await logActivity('Projects', `Created project: ${req.body.name}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/projects/reorder', authenticateToken, async (req, res) => {
    const orders = req.body.orders ?? req.body;
    if (!Array.isArray(orders)) return res.status(400).json({ error: 'Expected ordered IDs' });
    try {
        for (const [index, id] of orders.entries()) {
            await supabase.from('projects').update({ display_order: index }).eq('id', id).throwOnError();
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/projects/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('projects').update(req.body).eq('id', req.params.id);
        if (error) throw error;
        await logActivity('Projects', `Updated project ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/projects/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('projects').delete().eq('id', req.params.id);
        if (error) throw error;
        await logActivity('Projects', `Deleted project ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: TIMELINE SECTION
// ==========================================
app.get('/api/timeline', async (req, res) => {
    try {
        const { data, error } = await supabase.from('timeline').select('*').order('display_order', { ascending: true });
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/timeline/:id', async (req, res) => {
    try {
        const { data, error } = await supabase.from('timeline').select('*').eq('id', req.params.id).single();
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/timeline', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('timeline').insert(req.body);
        if (error) throw error;
        await logActivity('Timeline', `Created timeline event: ${req.body.title}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/timeline/reorder', authenticateToken, async (req, res) => {
    const orders = req.body.orders ?? req.body;
    if (!Array.isArray(orders)) return res.status(400).json({ error: 'Expected ordered IDs' });
    try {
        for (const [index, id] of orders.entries()) {
            await supabase.from('timeline').update({ display_order: index }).eq('id', id).throwOnError();
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/timeline/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('timeline').update(req.body).eq('id', req.params.id);
        if (error) throw error;
        await logActivity('Timeline', `Updated timeline event ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/timeline/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('timeline').delete().eq('id', req.params.id);
        if (error) throw error;
        await logActivity('Timeline', `Deleted timeline event ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: CERTIFICATES SECTION
// ==========================================
app.get('/api/certificates', async (req, res) => {
    try {
        const { data, error } = await supabase.from('certificates').select('*').order('display_order', { ascending: true });
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/certificates/:id', async (req, res) => {
    try {
        const { data, error } = await supabase.from('certificates').select('*').eq('id', req.params.id).single();
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/certificates', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('certificates').insert(req.body);
        if (error) throw error;
        await logActivity('Certificates', `Created certificate: ${req.body.title}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/certificates/reorder', authenticateToken, async (req, res) => {
    const orders = req.body.orders ?? req.body;
    if (!Array.isArray(orders)) return res.status(400).json({ error: 'Expected ordered IDs' });
    try {
        for (const [index, id] of orders.entries()) {
            await supabase.from('certificates').update({ display_order: index }).eq('id', id).throwOnError();
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/certificates/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('certificates').update(req.body).eq('id', req.params.id);
        if (error) throw error;
        await logActivity('Certificates', `Updated certificate ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/certificates/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('certificates').delete().eq('id', req.params.id);
        if (error) throw error;
        await logActivity('Certificates', `Deleted certificate ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: CONTACT SETTINGS
// ==========================================
app.get('/api/contact', async (req, res) => {
    try {
        let { data, error } = await supabase.from('contact_settings').select('*').limit(1).single();
        if (error || !data) {
            const defaultContact = { phone: '+91 9959593027', email: 'shaikhafijulrehaman@gmail.com', location: 'Vijayawada, Andhra Pradesh, India' };
            const { data: inserted } = await supabaseAdmin.from('contact_settings').insert(defaultContact).select().single();
            data = inserted;
        }
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/contact', authenticateToken, async (req, res) => {
    try {
        const { data: existing } = await supabase.from('contact_settings').select('id').limit(1).single();
        let query;
        if (existing) {
            query = supabase.from('contact_settings').update(req.body).eq('id', existing.id);
        } else {
            query = supabase.from('contact_settings').insert(req.body);
        }
        const { error } = await query;
        if (error) throw error;
        await logActivity('Contact', 'Updated Contact information parameters', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: SOCIAL LINKS
// ==========================================
app.get('/api/socials', async (req, res) => {
    try {
        let { data, error } = await supabase.from('social_links').select('*').limit(1).single();
        if (error || !data) {
            const defaultSocials = { github: 'https://github.com/shaikhafijulrehaman-ops', linkedin: 'https://www.linkedin.com/in/shaik-hafijulrehaman-b78793358', whatsapp: 'https://wa.me/919959593027' };
            const { data: inserted } = await supabaseAdmin.from('social_links').insert(defaultSocials).select().single();
            data = inserted;
        }
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/socials', authenticateToken, async (req, res) => {
    try {
        const { data: existing } = await supabase.from('social_links').select('id').limit(1).single();
        let query;
        if (existing) {
            query = supabase.from('social_links').update(req.body).eq('id', existing.id);
        } else {
            query = supabase.from('social_links').insert(req.body);
        }
        const { error } = await query;
        if (error) throw error;
        await logActivity('Socials', 'Updated Social URLs configuration details', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: SEO SETTINGS
// ==========================================
app.get('/api/seo', async (req, res) => {
    try {
        let { data, error } = await supabase.from('seo_settings').select('*').limit(1).single();
        if (error || !data) {
            const defaultSEO = { title: 'Shaik Hafijulrehaman | AI/ML Student & Full Stack Developer', description: 'Building AI-powered applications and modern web experiences.', keywords: 'AI/ML Student, Full Stack Developer, Shaik Hafijulrehaman' };
            const { data: inserted } = await supabaseAdmin.from('seo_settings').insert(defaultSEO).select().single();
            data = inserted;
        }
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/seo', authenticateToken, async (req, res) => {
    try {
        const { data: existing } = await supabase.from('seo_settings').select('id').limit(1).single();
        let query;
        if (existing) {
            query = supabase.from('seo_settings').update(req.body).eq('id', existing.id);
        } else {
            query = supabase.from('seo_settings').insert(req.body);
        }
        const { error } = await query;
        if (error) throw error;
        await logActivity('SEO', 'Updated SEO indexing tags details', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// WEBSITE SETTINGS (FAVICONS)
// ==========================================
app.get('/api/settings', async (req, res) => {
    try {
        const value = await getSettingsValue('website_settings', { portfolio_favicon_url: '', uxi_favicon_url: '', admin_favicon_url: '' });
        res.json(value);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/settings', authenticateToken, async (req, res) => {
    try {
        await setSettingsValue('website_settings', req.body);
        await logActivity('Settings', 'Updated Website Settings parameters', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// MOBILE PORT NAVIGATION & FAB MENU SETTINGS
// ==========================================
app.get('/api/settings/fab', async (req, res) => {
    try {
        const value = await getSettingsValue('mobile_fab_settings', { is_enabled: true, custom_image_url: '', icon_class: 'fa-solid fa-bars', button_size: 60, position: 'bottom-right', bg_color: '#2563eb', border_radius: 50, glow_effect: true, animation_type: 'pulse', menu_items: [] });
        res.json(value);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/settings/fab', authenticateToken, async (req, res) => {
    try {
        await setSettingsValue('mobile_fab_settings', req.body);
        await logActivity('MobileFAB', 'Updated Mobile floating menu parameters', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/settings/mobile-nav', async (req, res) => {
    try {
        const value = await getSettingsValue('mobile_navigation_settings', { is_enabled: true, is_fab_enabled: true, custom_image_url: '', icon_class: 'fa-solid fa-compass', button_size: 60, position: 'bottom-right', bg_color: 'linear-gradient(135deg, #3b82f6, #1d4ed8)', border_style: '1px solid rgba(255, 255, 255, 0.2)', shadow_style: '0 8px 32px 0 rgba(31, 38, 135, 0.3)', animation_type: 'pulse', menu_items: [] });
        res.json(value);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/settings/mobile-nav', authenticateToken, async (req, res) => {
    try {
        const previous = await getSettingsValue('mobile_navigation_settings');
        await setSettingsValue('mobile_navigation_settings', { ...previous, ...req.body, menu_items: previous.menu_items || [] });
        await logActivity('MobileNav', 'Updated Mobile navbar coordinates settings', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// DYNAMIC BACKDROP BACKGROUNDS SETTINGS
// ==========================================
app.get('/api/backgrounds', async (req, res) => {
    try {
        const { data } = await supabaseAdmin.from('settings').select('value').eq('key', 'background_settings').single();
        if (data) return res.json(data.value);
        
        // Seed default
        const defaultBgs = { hero_bg_type: 'image', hero_bg_image: '', hero_bg_video: '', hero_overlay_enable: false, hero_overlay_color: '#000000', hero_overlay_opacity: 50, about_bg_image: '', projects_bg_image: '', uxi_bg_image: '', contact_bg_image: '' };
        await setSettingsValue('background_settings', defaultBgs);
        res.json(defaultBgs);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/settings/backgrounds', async (req, res) => {
    try {
        const { data } = await supabaseAdmin.from('settings').select('value').eq('key', 'background_settings').single();
        if (data) return res.json(data.value);
        
        const defaultBgs = { hero_bg_type: 'image', hero_bg_image: '', hero_bg_video: '', hero_overlay_enable: false, hero_overlay_color: '#000000', hero_overlay_opacity: 50, about_bg_image: '', projects_bg_image: '', uxi_bg_image: '', contact_bg_image: '' };
        await setSettingsValue('background_settings', defaultBgs);
        res.json(defaultBgs);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/backgrounds', authenticateToken, async (req, res) => {
    try {
        await setSettingsValue('background_settings', req.body);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/settings/backgrounds', authenticateToken, async (req, res) => {
    try {
        await setSettingsValue('background_settings', req.body);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// SUPABASE STORAGE ASSET UPLOADS AND MEDIA MANAGER
// ==========================================

// Upload files directly to Cloudinary and register in Supabase
app.post('/api/media/upload', authenticateToken, upload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    
    const folder = req.query.folder || '';
    const cleanOrigName = req.file.originalname.replace(/[^a-zA-Z0-9.]/g, '_');
    const fileName = `${Date.now()}_${cleanOrigName}`;
    
    const ext = path.extname(fileName);
    const baseName = path.basename(fileName, ext);
    const folderPath = folder ? `portfolio/${folder}` : 'portfolio';
    const publicId = `${folderPath}/${baseName}`;

    try {
        const resourceType = getCloudinaryResourceType(fileName);
        
        // Upload file buffer to Cloudinary
        const result = await uploadFromBuffer(req.file.buffer, {
            public_id: publicId,
            resource_type: resourceType
        });

        const fileUrl = result.secure_url;

        // Record entry in media_library table
        const { data: dbData, error: dbErr } = await supabaseAdmin
            .from('media_library')
            .insert({
                name: fileName,
                url: fileUrl,
                size: req.file.size || result.bytes,
                mtime: new Date(),
                folder: folder || ''
            })
            .select()
            .single();

        if (dbErr) throw dbErr;

        res.json({ success: true, url: fileUrl, media: dbData });
    } catch (err) {
        res.status(500).json({ error: 'Cloudinary upload failed: ' + err.message });
    }
});

// Fetch paginated media gallery
app.get('/api/media', authenticateToken, async (req, res) => {
    const search = req.query.search || '';
    const folder = req.query.folder || '';
    const type = req.query.type || 'all'; // 'image', 'video', 'all'
    const sort = req.query.sort || 'newest';
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 12;
    const offset = (page - 1) * limit;

    try {
        let query = supabaseAdmin
            .from('media_library')
            .select('*', { count: 'exact' })
            .eq('is_deleted', false);

        if (folder) {
            query = query.eq('folder', folder);
        } else {
            query = query.eq('folder', '');
        }

        if (search) {
            query = query.ilike('name', `%${search}%`);
        }

        if (type === 'image') {
            query = query.or('name.ilike.%.png,name.ilike.%.jpg,name.ilike.%.jpeg,name.ilike.%.gif,name.ilike.%.svg,name.ilike.%.webp');
        } else if (type === 'video') {
            query = query.or('name.ilike.%.mp4,name.ilike.%.webm,name.ilike.%.ogg,name.ilike.%.mov');
        }

        if (sort === 'newest' || sort === 'date-desc') {
            query = query.order('mtime', { ascending: false });
        } else if (sort === 'oldest' || sort === 'date-asc') {
            query = query.order('mtime', { ascending: true });
        } else if (['alphabetical', 'name-asc', 'name-desc'].includes(sort)) {
            query = query.order('name', { ascending: sort !== 'name-desc' });
        }

        // Apply pagination
        query = query.range(offset, offset + limit - 1);

        const { data, count, error } = await query;
        if (error) throw error;

        const filesList = (data || []).map(m => ({
            name: m.name,
            url: m.url,
            size: m.size,
            mtime: m.mtime,
            isDir: false
        }));

        // Fetch folders list
        const { data: allItems, error: allItemsErr } = await supabaseAdmin
            .from('media_library')
            .select('folder');
            
        let folders = [];
        if (!allItemsErr && allItems) {
            folders = [...new Set(allItems.map(item => item.folder).filter(f => f && f.length > 0))];
        }

        // Extract immediate subfolders
        let finalDirs = [];
        if (!search) {
            const subfolders = new Set();
            folders.forEach(f => {
                if (!folder || f.startsWith(folder + '/')) {
                    const relative = folder ? f.slice(folder.length + 1) : f;
                    if (relative) {
                        const firstPart = relative.split('/')[0];
                        if (firstPart) {
                            subfolders.add(firstPart);
                        }
                    }
                }
            });
            subfolders.forEach(dirName => {
                finalDirs.push({
                    name: dirName,
                    url: '',
                    size: 0,
                    mtime: new Date(),
                    isDir: true
                });
            });
        }

        const totalItems = (count || 0) + finalDirs.length;
        res.json({
            total: totalItems,
            page,
            limit,
            pages: Math.max(1, Math.ceil((count || 0) / limit)),
            list: page === 1 ? [...finalDirs, ...filesList] : filesList
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Create folder (represented in path structures)
app.post('/api/media/folder', authenticateToken, async (req, res) => {
    const { name, parent } = req.body;
    if (!name) return res.status(400).json({ error: 'Folder name is required' });

    const folderPath = parent ? `${parent}/${name}` : name;
    
    try {
        // Create dummy placeholder to register folder in database
        const { error } = await supabaseAdmin.from('media_library').insert({
            name: `.folder_${Date.now()}`,
            url: '',
            size: 0,
            folder: folderPath,
            is_deleted: true // marked deleted so it is hidden in files, but keeps folder reference active
        });

        if (error) throw error;
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Check file usages
app.get('/api/media/usage', authenticateToken, async (req, res) => {
    const name = req.query.name;
    if (!name) return res.status(400).json({ error: 'Asset name required' });

    try {
        const regexTerm = `%${name}%`;
        const inUse = [];

        // Check Hero
        const { data: hero } = await supabaseAdmin.from('hero')
            .select('*')
            .or(`avatar_url.ilike.${regexTerm},background_url.ilike.${regexTerm},video_path.ilike.${regexTerm}`);
        if (hero && hero.length > 0) inUse.push('Hero');

        // Check About
        const { data: about } = await supabaseAdmin.from('about')
            .select('*')
            .ilike('image_url', regexTerm);
        if (about && about.length > 0) inUse.push('About');

        // Check Projects
        const { data: projects } = await supabaseAdmin.from('projects')
            .select('*')
            .ilike('image_url', regexTerm);
        if (projects && projects.length > 0) inUse.push('Projects');

        // Check Certificates
        const { data: certs } = await supabaseAdmin.from('certificates')
            .select('*')
            .ilike('image_url', regexTerm);
        if (certs && certs.length > 0) inUse.push('Certificates');

        // Check Timeline
        const { data: timeline } = await supabaseAdmin.from('timeline')
            .select('*')
            .ilike('logo_url', regexTerm);
        if (timeline && timeline.length > 0) inUse.push('Timeline');

        // Check Team Members
        const { data: team } = await supabaseAdmin.from('team_members')
            .select('*')
            .ilike('photo_url', regexTerm);
        if (team && team.length > 0) inUse.push('Team Members');

        res.json({ inUse: inUse.length > 0, sections: inUse, usages: inUse });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Delete file permanently from storage and media library database
app.delete('/api/media/:name', authenticateToken, async (req, res) => {
    const { name } = req.params;
    const folder = req.query.folder || '';

    try {
        const { data: media } = await supabaseAdmin.from('media_library').select('*').eq('name', name).single();
        if (!media) return res.status(404).json({ error: 'Asset not found' });

        // Delete from Cloudinary
        const activeFolder = media.folder || folder || '';
        const publicId = getCloudinaryPublicId(activeFolder, media.name);
        const resourceType = getCloudinaryResourceType(media.name);
        
        await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });

        // Delete from media library database table
        const { error: dbErr } = await supabaseAdmin.from('media_library').delete().eq('id', media.id);
        if (dbErr) throw dbErr;

        await logActivity('Media', `Permanently deleted file: ${name}`, req);
        res.json({ success: true, message: 'File deleted permanently.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Rename file
app.put('/api/media/rename', authenticateToken, async (req, res) => {
    const { oldName, newName, folder } = req.body;
    if (!oldName || !newName) return res.status(400).json({ error: 'Old name and new name required' });

    try {
        const { data: media } = await supabaseAdmin.from('media_library').select('*').eq('name', oldName).single();
        if (!media) return res.status(404).json({ error: 'Asset not found' });

        const activeFolder = media.folder || folder || '';
        const oldPublicId = getCloudinaryPublicId(activeFolder, oldName);
        const newPublicId = getCloudinaryPublicId(activeFolder, newName);
        const resourceType = getCloudinaryResourceType(oldName);

        // Rename asset in Cloudinary
        const result = await cloudinary.uploader.rename(oldPublicId, newPublicId, {
            resource_type: resourceType,
            overwrite: true
        });

        const fileUrl = result.secure_url;

        // Update database entry
        await supabaseAdmin.from('media_library').update({
            name: newName,
            url: fileUrl,
            mtime: new Date()
        }).eq('id', media.id);

        await logActivity('Media', `Renamed asset from ${oldName} to ${newName}`, req);
        res.json({ success: true, url: fileUrl });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Replace file content
app.post('/api/media/replace/:name', authenticateToken, upload.single('file'), async (req, res) => {
    const { name } = req.params;
    const folder = req.query.folder || '';

    if (!req.file) return res.status(400).json({ error: 'Replacement file required' });

    try {
        const { data: media } = await supabaseAdmin.from('media_library').select('*').eq('name', name).single();
        if (!media) return res.status(404).json({ error: 'Asset not found' });

        const activeFolder = media.folder || folder || '';
        const publicId = getCloudinaryPublicId(activeFolder, name);
        const resourceType = getCloudinaryResourceType(name);

        // Overwrite file content in Cloudinary
        const result = await uploadFromBuffer(req.file.buffer, {
            public_id: publicId,
            resource_type: resourceType,
            overwrite: true,
            invalidate: true
        });

        const fileUrl = result.secure_url;

        // Update DB
        await supabaseAdmin.from('media_library').update({
            url: fileUrl,
            size: req.file.size || result.bytes,
            mtime: new Date()
        }).eq('id', media.id);

        await logActivity('Media', `Replaced content for file: ${name}`, req);
        res.json({ success: true, url: fileUrl });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Resume PDF Upload
app.post('/api/resume/upload', authenticateToken, upload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No PDF file uploaded' });

    const fileName = `resume_${Date.now()}.pdf`;
    const publicId = `portfolio/resume_${Date.now()}`;
    
    try {
        // Upload PDF to Cloudinary as 'raw' resource
        const result = await uploadFromBuffer(req.file.buffer, {
            public_id: publicId,
            resource_type: 'raw'
        });

        const fileUrl = result.secure_url;

        // Update hero resume URL
        const { data: existing } = await supabase.from('hero').select('id').limit(1).single();
        if (existing) {
            await supabase.from('hero').update({ resume_url: fileUrl }).eq('id', existing.id);
        }

        await logActivity('Resume', 'Uploaded new active Resume file', req);
        res.json({ success: true, url: fileUrl });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: UXI STARTUP PAGE GENERAL INFO
// ==========================================
app.get('/api/uxi/general', async (req, res) => {
    try {
        const value = await getSettingsValue('uxi_general', {
            logo_url: 'images/uxi_website.png',
            about_copy: 'UXI (Unified eXperience Intelligence) co-founded by passionate developers building modern digital solutions.',
            about_title: 'About UXI',
            about_story: 'UXI co-founded by passionate developers building modern digital solutions.',
            mission: 'To empower organizations with intelligence-driven experiences.',
            vision: 'A future where technology and human experience blend seamlessly.',
            founded_year: '2026',
            email: 'contact@uxitech.in',
            phone: '+91 9959593027',
            location: 'Vijayawada, Andhra Pradesh, India',
            website_link: 'https://uxitech.in',
            hero_title: 'UXI',
            hero_subtitle: 'Unified eXperience Intelligence',
            hero_desc: 'Building modern digital experiences through AI, Web Development and scalable software solutions.',
            linkedin: '#',
            github: '#',
            instagram: '#',
            whatsapp: '#',
            seo_title: 'UXI – Unified eXperience Intelligence',
            seo_desc: 'Building modern digital experiences through AI, Web Development and scalable software solutions.',
            seo_keywords: 'UXI, AI, Web Development',
            footer_text: '© UXI – Unified eXperience Intelligence',
            footer_btn_text: 'Visit UXITECH',
            footer_btn_link: 'https://uxitech.in',
            footer_tagline: 'Empowering the next generation of seamless web experiences.'
        });
        res.json(value);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/uxi/general', authenticateToken, async (req, res) => {
    try {
        await setSettingsValue('uxi_general', { ...await getSettingsValue('uxi_general'), ...req.body });
        await logActivity('UXI', 'Updated UXI startup general settings details', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: UXI STARTUP PAGE TEAM MEMBERS
// ==========================================
app.get('/api/uxi/team', async (req, res) => {
    try {
        const { data, error } = await supabase.from('team_members').select('*').order('display_order', { ascending: true });
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/uxi/team/:id', async (req, res) => {
    try {
        const { data, error } = await supabase.from('team_members').select('*').eq('id', req.params.id).single();
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/uxi/team', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('team_members').insert(req.body);
        if (error) throw error;
        await logActivity('UXI', `Created team member: ${req.body.name}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/uxi/team/reorder', authenticateToken, async (req, res) => {
    const orders = req.body.orders ?? req.body;
    if (!Array.isArray(orders)) return res.status(400).json({ error: 'Expected ordered IDs' });
    try {
        for (const [index, id] of orders.entries()) {
            await supabase.from('team_members').update({ display_order: index }).eq('id', id).throwOnError();
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/uxi/team/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('team_members').update(req.body).eq('id', req.params.id);
        if (error) throw error;
        await logActivity('UXI', `Updated team member ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/uxi/team/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('team_members').delete().eq('id', req.params.id);
        if (error) throw error;
        await logActivity('UXI', `Deleted team member ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// CRUD: UXI STARTUP PAGE PROJECTS
// ==========================================
app.get('/api/uxi/projects', async (req, res) => {
    try {
        const { data, error } = await supabase.from('uxi_projects').select('*').order('display_order', { ascending: true });
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/uxi/projects/:id', async (req, res) => {
    try {
        const { data, error } = await supabase.from('uxi_projects').select('*').eq('id', req.params.id).single();
        if (error) throw error;
        res.json(data);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/uxi/projects', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('uxi_projects').insert(req.body);
        if (error) throw error;
        await logActivity('UXI', `Created UXI project: ${req.body.name}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/uxi/projects/reorder', authenticateToken, async (req, res) => {
    const orders = req.body.orders ?? req.body;
    if (!Array.isArray(orders)) return res.status(400).json({ error: 'Expected ordered IDs' });
    try {
        for (const [index, id] of orders.entries()) {
            await supabase.from('uxi_projects').update({ display_order: index }).eq('id', id).throwOnError();
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/uxi/projects/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('uxi_projects').update(req.body).eq('id', req.params.id);
        if (error) throw error;
        await logActivity('UXI', `Updated UXI project ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/uxi/projects/:id', authenticateToken, async (req, res) => {
    try {
        const { error } = await supabase.from('uxi_projects').delete().eq('id', req.params.id);
        if (error) throw error;
        await logActivity('UXI', `Deleted UXI project ID: ${req.params.id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// SYSTEM EXPORTS & DATABASE BACKUPS SYSTEM
// ==========================================

// GET Database Export JSON Data
app.get('/api/admin/export', authenticateToken, async (req, res) => {
    try {
        const tables = ['hero', 'about', 'skills', 'projects', 'timeline', 'certificates', 'team_members', 'contact_settings', 'seo_settings', 'social_links', 'media_library', 'settings', 'uxi_projects'];
        const dump = {};
        
        for (const table of tables) {
            const query = supabaseAdmin.from(table).select('*');
            if (table === 'settings') query.neq('key', 'db_backups');
            const { data } = await query.throwOnError();
            dump[table] = data || [];
        }
        
        res.json(dump);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST Database Import JSON Data
app.post('/api/admin/import', authenticateToken, async (req, res) => {
    const data = req.body;
    try {
        await supabaseAdmin.rpc('restore_portfolio', { snapshot: data }).throwOnError();
        await logActivity('Import', 'Restored database configurations from direct JSON import', req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// GET list backups
app.get('/api/admin/backups', authenticateToken, async (req, res) => {
    try {
        const value = await getSettingsValue('db_backups', []);
        res.json(value);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST create backup
app.post('/api/admin/backup', authenticateToken, async (req, res) => {
    try {
        const tables = ['hero', 'about', 'skills', 'projects', 'timeline', 'certificates', 'team_members', 'contact_settings', 'seo_settings', 'social_links', 'media_library', 'settings', 'uxi_projects'];
        const dump = {};
        
        for (const table of tables) {
            const query = supabaseAdmin.from(table).select('*');
            if (table === 'settings') query.neq('key', 'db_backups');
            const { data } = await query.throwOnError();
            dump[table] = data || [];
        }

        const backups = await getSettingsValue('db_backups', []);
        const newBackup = {
            id: `backup_${Date.now()}`,
            timestamp: new Date(),
            data: dump
        };
        backups.push(newBackup);
        await setSettingsValue('db_backups', backups);

        await logActivity('Backup', 'Generated database backup snapshot', req);
        res.json({ success: true, backup: newBackup });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST restore backup
app.post('/api/admin/restore/:id', authenticateToken, async (req, res) => {
    const { id } = req.params;
    try {
        const backups = await getSettingsValue('db_backups', []);
        const backup = backups.find(b => b.id === id);
        if (!backup) return res.status(404).json({ error: 'Backup not found' });

        await supabaseAdmin.rpc('restore_portfolio', { snapshot: backup.data }).throwOnError();
        await logActivity('Restore', `Restored database configuration from backup snapshot: ${id}`, req);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// DELETE delete backup
app.delete('/api/admin/backups/:id', authenticateToken, async (req, res) => {
    const { id } = req.params;
    try {
        let backups = await getSettingsValue('db_backups', []);
        backups = backups.filter(b => b.id !== id);
        await setSettingsValue('db_backups', backups);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// GET Dashboard stats
app.get('/api/dashboard/stats', async (req, res) => {
    try {
        const [projRes, skillRes, certRes, timelineRes] = await Promise.all([
            supabase.from('projects').select('*', { count: 'exact', head: true }),
            supabase.from('skills').select('*', { count: 'exact', head: true }),
            supabase.from('certificates').select('*', { count: 'exact', head: true }),
            supabase.from('timeline').select('*', { count: 'exact', head: true })
        ]);
        
        res.json({
            projects: projRes.count || 0,
            skills: skillRes.count || 0,
            certificates: certRes.count || 0,
            timeline: timelineRes.count || 0
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET Mobile navigation Fab menu settings
app.get('/api/mobilenav/fab', async (req, res) => {
    try {
        const nav = await getSettingsValue('mobile_navigation_settings', {
            is_enabled: true,
            is_fab_enabled: true,
            custom_image_url: '',
            icon_class: 'fa-solid fa-compass',
            button_size: 60,
            position: 'bottom-right',
            bg_color: 'linear-gradient(135deg, #3b82f6, #1d4ed8)',
            border_style: '1px solid rgba(255, 255, 255, 0.2)',
            shadow_style: '0 8px 32px 0 rgba(31, 38, 135, 0.3)',
            animation_type: 'pulse',
            menu_items: []
        });
        res.json(nav);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET Mobile navigation menu item by ID
app.get('/api/mobilenav/fab/:id', async (req, res) => {
    try {
        const nav = await getSettingsValue('mobile_navigation_settings', { menu_items: [] });
        const item = nav.menu_items.find(i => i.id === req.params.id || i._id === req.params.id);
        if (!item) return res.status(404).json({ error: 'Navigation item not found' });
        res.json(item);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST Create Mobile navigation menu item
app.post('/api/mobilenav/fab', authenticateToken, async (req, res) => {
    try {
        const nav = await getSettingsValue('mobile_navigation_settings', {
            is_enabled: true,
            is_fab_enabled: true,
            custom_image_url: '',
            icon_class: 'fa-solid fa-compass',
            button_size: 60,
            position: 'bottom-right',
            bg_color: 'linear-gradient(135deg, #3b82f6, #1d4ed8)',
            border_style: '1px solid rgba(255, 255, 255, 0.2)',
            shadow_style: '0 8px 32px 0 rgba(31, 38, 135, 0.3)',
            animation_type: 'pulse',
            menu_items: []
        });
        
        const { label, description, icon_class, url, target_type, is_enabled } = req.body;
        const newItem = {
            id: `item_${Date.now()}`,
            _id: `item_${Date.now()}`,
            label,
            description: description || '',
            icon_class,
            url,
            target_type: target_type || 'scroll',
            is_enabled: is_enabled !== undefined ? !!is_enabled : true
        };
        
        nav.menu_items.push(newItem);
        await setSettingsValue('mobile_navigation_settings', nav);
        res.json({ success: true, item: newItem });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// PUT Update Mobile navigation menu item
app.put('/api/mobilenav/fab/reorder', authenticateToken, async (req, res) => {
    try {
        const { orders } = req.body;
        const nav = await getSettingsValue('mobile_navigation_settings', { menu_items: [] });

        const reordered = [];
        for (const id of orders) {
            const item = nav.menu_items.find(i => i.id === id || i._id === id);
            if (item) reordered.push(item);
        }
        if (new Set(reordered).size !== nav.menu_items.length || reordered.length !== nav.menu_items.length) {
            return res.status(400).json({ error: 'Refresh the menu before reordering.' });
        }
        nav.menu_items = reordered;
        await setSettingsValue('mobile_navigation_settings', nav);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.put('/api/mobilenav/fab/:id', authenticateToken, async (req, res) => {
    try {
        const nav = await getSettingsValue('mobile_navigation_settings', { menu_items: [] });
        const itemIndex = nav.menu_items.findIndex(i => i.id === req.params.id || i._id === req.params.id);
        if (itemIndex === -1) return res.status(404).json({ error: 'Navigation item not found' });
        
        const { label, description, icon_class, url, target_type, is_enabled } = req.body;
        nav.menu_items[itemIndex] = {
            ...nav.menu_items[itemIndex],
            label: label !== undefined ? label : nav.menu_items[itemIndex].label,
            description: description !== undefined ? description : nav.menu_items[itemIndex].description,
            icon_class: icon_class !== undefined ? icon_class : nav.menu_items[itemIndex].icon_class,
            url: url !== undefined ? url : nav.menu_items[itemIndex].url,
            target_type: target_type !== undefined ? target_type : nav.menu_items[itemIndex].target_type,
            is_enabled: is_enabled !== undefined ? !!is_enabled : nav.menu_items[itemIndex].is_enabled
        };
        
        await setSettingsValue('mobile_navigation_settings', nav);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// DELETE Mobile navigation menu item
app.delete('/api/mobilenav/fab/:id', authenticateToken, async (req, res) => {
    try {
        const nav = await getSettingsValue('mobile_navigation_settings', { menu_items: [] });
        nav.menu_items = nav.menu_items.filter(i => i.id !== req.params.id && i._id !== req.params.id);
        await setSettingsValue('mobile_navigation_settings', nav);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// PUT Reorder Mobile navigation menu items


// POST Settings Logo direct file upload
app.post('/api/settings/upload', authenticateToken, upload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    
    const fileName = `${Date.now()}_${req.file.originalname.replace(/[^a-zA-Z0-9.]/g, '_')}`;
    try {
        const { error } = await supabaseAdmin.storage
            .from('media')
            .upload(fileName, req.file.buffer, {
                contentType: req.file.mimetype,
                duplex: 'half'
            });
        if (error) throw error;
        
        const { data } = supabaseAdmin.storage.from('media').getPublicUrl(fileName);
        res.json({ success: true, url: data.publicUrl });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST Delete media asset by path
app.post('/api/media/delete', authenticateToken, async (req, res) => {
    const { path: relativePath } = req.body;
    if (!relativePath) return res.status(400).json({ error: 'Path is required' });
    
    try {
        const filename = relativePath.split('/').pop();
        const { error: removeErr } = await supabaseAdmin.storage.from('media').remove([relativePath]);
        if (removeErr) throw removeErr;
        
        await supabaseAdmin.from('media_library').delete().eq('name', filename);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

if (require.main === module) {
    app.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
}

module.exports = app;
