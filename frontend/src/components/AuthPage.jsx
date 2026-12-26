import React, { useState } from 'react';
import {
  ShieldCheck,
  Mail,
  Lock,
  User,
  Eye,
  EyeOff,
  ArrowRight,
  PhoneCall,
  AlertCircle,
  CheckCircle2,
  Sparkles,
} from 'lucide-react';
import { api } from '../api/client';
import { accounts as ROLE_OPTIONS, officialLogin, isBusinessRole } from '../api/accounts';

export default function AuthPage({
  onAuthComplete,
  onReplaySplash,
  onOpenSOS,
}) {
  const [authTab, setAuthTab] = useState('login'); // 'login' | 'signup' | 'forgot'
  const [role, setRole] = useState('citizen');
  const canLogin = officialLogin || role === 'citizen' || isBusinessRole(role);
  const [emailOrId, setEmailOrId] = useState('');
  const [staffId,setStaffId]=useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [showPass, setShowPass] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const selectedRoleCfg = ROLE_OPTIONS.find((r) => r.id === role) || ROLE_OPTIONS[0];

  const selectRole = (id) => {
    setRole(id);setStaffId("");
    setErrorMsg('');
    setInfoMsg('');
    setEmailOrId('');
    setPassword('');
    setShowPass(false);
    setConfirmPassword('');

  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading) return;
    setErrorMsg('');
    setInfoMsg('');
    const userId = emailOrId.trim();
    if (authTab === 'forgot') {
      setInfoMsg('Contact your RakshaPath administrator to recover your account.');
      return;
    }
    if (!userId || !password) return setErrorMsg('Enter your ID and password.');
    const register = authTab === 'signup';
    if (register && (!fullName.trim() || password !== confirmPassword || password.length < 12)) {
      return setErrorMsg('Enter your display name and matching passwords of at least 12 characters.');
    }
    if(!officialLogin&&!register&&userId.toLowerCase()==='demo.raksha'&&password==='Practice@2026'){
      window.location.hash='#/demo/'+role;return;
    }
    if (role === 'citizen' && !/^[a-z0-9][a-z0-9_.+@-]{2,119}$/i.test(userId)) {
      return setErrorMsg('Use a 3–120 character ID starting with a letter or number, without spaces.');
    }
    setLoading(true);
    try {
      const result = await api.login({ userId, staffId, password, role, register, displayName: fullName.trim() });
      setPassword('');
      setConfirmPassword('');
      onAuthComplete?.(result, isBusinessRole(role));
    } catch (err) {
      setErrorMsg(err.status === 401 || err.status === 403 ? 'ID, password or assigned role does not match.'
        : err.status === 429 ? 'Too many attempts. Try again later.'
        : err.status === 422 ? 'Check your ID, name (up to 80 characters) and password (12–128 characters).'
        : err.status === 409 ? 'Choose another user ID.'
        : 'Login unavailable. Please try again later.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#FFF9F5] relative flex flex-col justify-between px-4 py-6 sm:px-6 overflow-y-auto">
      {/* Subtle soft peach radial atmosphere */}
      <div
        className="pointer-events-none fixed inset-0 overflow-hidden"
        aria-hidden="true"
      >
        <div className="absolute -top-28 -right-24 w-80 h-80 rounded-full bg-[#FCE9DD] opacity-80 blur-3xl" />
        <div className="absolute -bottom-28 -left-24 w-80 h-80 rounded-full bg-[#FCE9DD] opacity-70 blur-3xl" />
      </div>

      {/* Top minimal header */}
      <div className="relative z-10 max-w-md w-full mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#F28C45] to-[#E87532] flex items-center justify-center shadow-soft">
            <ShieldCheck className="w-5 h-5 text-white" />
          </div>
          <div>
            <span className="font-display font-extrabold text-base text-[#202124] tracking-tight">
              RakshaPath
            </span>
            <span className="block text-[11px] text-[#737373]">Safe Emergency Navigation</span>
          </div>
        </div>

        {onReplaySplash && (
          <button
            type="button"
            onClick={onReplaySplash}
            className="text-xs font-semibold text-[#E87532] hover:text-[#F28C45] px-2.5 py-1 rounded-full bg-[#FCE9DD]/70 transition"
          >
            Intro
          </button>
        )}
      </div>

      {/* Main Centered Login Card */}
      <div className="relative z-10 max-w-md w-full mx-auto my-6">
        <div className="bg-white rounded-3xl border border-[#F0E5DD] shadow-soft p-6 sm:p-8">
          <div className="text-center mb-6">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FCE9DD] text-[#E87532] text-xs font-semibold mb-3">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Safe Route &amp; Rescue Access</span>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#202124] tracking-tight">
              Welcome to RakshaPath
            </h1>
            <p className="text-sm text-[#737373] mt-1.5">
              {authTab === 'login' && 'Sign in to plan safer routes during emergencies.'}
              {authTab === 'signup' && 'Create your RakshaPath account in seconds.'}
              {authTab === 'forgot' && 'Recover access to your RakshaPath account.'}
            </p>
          </div>

          {!officialLogin && <a href="#/business" className="block text-center text-sm font-bold text-orange-800 underline mb-4">Create or join a company workspace</a>}
          {!officialLogin && <a href="#/demo/citizen" className="block text-center text-sm font-bold text-orange-800 underline mb-4">Try a citizen report in demo mode</a>}
          {/* Auth Mode Tabs */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] mb-5">
            <button
              type="button"
              disabled={loading} onClick={() => { selectRole(role); setAuthTab('login'); setErrorMsg(''); setInfoMsg(''); }}
              className={`py-2 rounded-xl text-sm font-bold transition ${
                authTab === 'login'
                  ? 'bg-white text-[#202124] shadow-sm border border-[#F0E5DD]'
                  : 'text-[#737373] hover:text-[#202124]'
              }`}
            >
              Log In
            </button>
            <button
              type="button"
              disabled={loading} onClick={() => { selectRole('citizen'); setAuthTab('signup'); setErrorMsg(''); setInfoMsg(''); }}
              className={`py-2 rounded-xl text-sm font-bold transition ${
                authTab === 'signup'
                  ? 'bg-white text-[#202124] shadow-sm border border-[#F0E5DD]'
                  : 'text-[#737373] hover:text-[#202124]'
              }`}
            >
              Sign Up
            </button>
          </div>

          {/* Role Selection Chips */}
          {authTab !== 'forgot' && (
            <div className="mb-5">
              <label className="block text-xs font-bold text-[#737373] uppercase tracking-wider mb-2">
                {authTab === 'signup' ? 'Citizen registration' : 'Choose your role'}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {ROLE_OPTIONS.slice(0, authTab === 'signup' ? 1 : 5).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    disabled={loading} aria-pressed={role === r.id} onClick={() => selectRole(r.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold transition border ${
                      role === r.id
                        ? 'bg-[#FCE9DD] text-[#E87532] border-[#F6B17A]'
                        : 'bg-[#FFF9F5] text-[#737373] border-[#F0E5DD] hover:text-[#202124]'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
              {authTab === 'login' && <select aria-label="Government and company roles"
                disabled={loading} className="mt-2 w-full border border-[#F0E5DD] bg-white text-xs rounded-xl p-2"
                value={ROLE_OPTIONS.slice(5).some(r => r.id === role) ? role : ''}
                onChange={e => selectRole(e.target.value || 'citizen')}>
                <option value="">Government &amp; company roles</option>
                {ROLE_OPTIONS.slice(5).map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
              </select>}
              <p className="text-xs text-[#737373] mt-2">{selectedRoleCfg.desc}</p>
            </div>
          )}

          {errorMsg && (
            <div className="mb-4 p-3 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {infoMsg && (
            <div className="mb-4 p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          <>
          {!officialLogin&&authTab==='login'&&<section className="bg-orange-50 p-3 mb-3 rounded-xl text-xs space-y-2">
            <b>Practice only · Shared test account</b>
            <p>demo.raksha / Practice@2026</p>
            <button type="button" className="underline font-bold text-orange-900" onClick={()=>{setEmailOrId('demo.raksha');setPassword('Practice@2026');setStaffId('');}}>Fill demo credentials</button>
          </section>}
          {isBusinessRole(role)&&role!=='company_admin'&&<label className="block text-xs font-semibold mb-3">Staff ID · Required for private team login
            <input className="block w-full p-3 border rounded-xl my-2" placeholder="Employee ID checked by owner" value={staffId} onChange={e=>setStaffId(e.target.value)}/>
            Register as Citizen, join the workspace and wait for roster approval. Internal roles confer no public authority.
          </label>}
          {officialLogin && role !== 'citizen' && <p className="text-xs mb-3">Use the ID and password issued by your organization for this role.</p>}
          {role === 'citizen' && authTab === 'signup' && <p className="mb-3 text-xs text-[#737373]">
            Use a unique password. Your email or ID is a login name only. Email verification and password recovery are unavailable.
          </p>}
          <form onSubmit={handleSubmit} className="space-y-4">
            {authTab === 'signup' && (
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1.5">
                  Display Name
                </label>
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] focus-within:border-[#F28C45] focus-within:bg-white transition">
                  <User className="w-4 h-4 text-[#737373] shrink-0" />
                  <input
                    type="text"
                    placeholder="e.g., Aarav Sharma"
                    maxLength={80}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full bg-transparent text-sm text-[#202124] placeholder-[#737373]/70 outline-none"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1.5">
                {role === 'citizen' || isBusinessRole(role) ? 'Email or User ID' : selectedRoleCfg.label + ' · Official ID'}
              </label>
              <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] focus-within:border-[#F28C45] focus-within:bg-white transition">
                <Mail className="w-4 h-4 text-[#737373] shrink-0" />
                <input
                  type="text"
                  autoComplete={canLogin ? 'username' : 'off'}
                  placeholder={!canLogin ? selectedRoleCfg.sample : role === 'citizen' || isBusinessRole(role) ? 'Your user ID' : 'Organization-issued ID'}
                  value={emailOrId}
                  onChange={(e) => setEmailOrId(e.target.value)}
                  className="w-full bg-transparent text-sm text-[#202124] placeholder-[#737373]/70 outline-none"
                />
              </div>
            </div>

            {authTab !== 'forgot' && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-[#202124]">
                    Password
                  </label>
                  {officialLogin && <button
                    type="button"
                    onClick={() => { setAuthTab('forgot'); setErrorMsg(''); setInfoMsg(''); }}
                    className="text-xs font-semibold text-[#E87532] hover:underline"
                  >
                    Forgot Password?
                  </button>}
                </div>
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] focus-within:border-[#F28C45] focus-within:bg-white transition">
                  <Lock className="w-4 h-4 text-[#737373] shrink-0" />
                  <input
                    type={showPass ? 'text' : 'password'}
                    autoComplete={!canLogin ? 'off' : authTab === 'login' ? 'current-password' : 'new-password'}
                    placeholder={authTab === 'signup' ? 'At least 12 characters' : 'Enter password'}
                    maxLength={128}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full bg-transparent text-sm text-[#202124] placeholder-[#737373]/70 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass(!showPass)}
                    className="text-[#737373] hover:text-[#202124]"
                    aria-label={showPass ? 'Hide password' : 'Show password'}
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {authTab === 'signup' && (
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1.5">
                  Confirm Password
                </label>
                <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-[#FFF9F5] border border-[#F0E5DD] focus-within:border-[#F28C45] focus-within:bg-white transition">
                  <Lock className="w-4 h-4 text-[#737373] shrink-0" />
                  <input
                    type={showPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="Re-enter password"
                    maxLength={128}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full bg-transparent text-sm text-[#202124] placeholder-[#737373]/70 outline-none"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 rounded-2xl raksha-btn-primary font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-60 mt-2"
            >
              <span>
                {loading
                  ? 'Signing In...'
                  : authTab === 'login'
                  ? (canLogin ? 'Log in as ' : 'Open demo as ') + selectedRoleCfg.label
                  : authTab === 'signup'
                  ? 'Create Safe Route Account'
                  : 'Request Recovery Instructions'}
              </span>
              {!loading && <ArrowRight className="w-4 h-4" />}
            </button>

            {authTab === 'forgot' && (
              <button
                type="button"
                disabled={loading} onClick={() => { selectRole(role); setAuthTab('login'); setErrorMsg(''); setInfoMsg(''); }}
                className="w-full py-2.5 rounded-2xl text-xs font-bold text-[#737373] hover:text-[#202124] transition"
              >
                ← Back to Log In
              </button>
            )}
          </form></>
        </div>
      </div>

      {/* Emergency SOS Footer (Always reachable even before login) */}
      <div className="relative z-10 max-w-md w-full mx-auto flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-white/80 border border-[#F0E5DD]">
        <div className="text-xs text-[#737373]">
          <strong className="text-[#202124]">Need urgent help?</strong>{' '}
          Call <a href="tel:112" className="text-[#DC2626] font-bold underline">112</a> or{' '}
          <a href="tel:108" className="text-[#E87532] font-bold underline">108</a>
        </div>
        {onOpenSOS && (
          <button
            type="button"
            onClick={onOpenSOS}
            className="px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center gap-1.5 shrink-0 transition"
          >
            <PhoneCall className="w-3.5 h-3.5" />
            <span>SOS</span>
          </button>
        )}
      </div>
    </div>
  );
}
