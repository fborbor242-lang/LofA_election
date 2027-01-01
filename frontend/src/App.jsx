import { Component, useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  LayoutDashboard, Users, UserPlus, BriefcaseBusiness, CalendarDays, Vote,
  Activity, Trophy, FileText, ShieldCheck, Settings, LogOut, Search,
  Download, Plus, Minus, CheckCircle2, Menu, X, Bell, ChevronRight, ChevronLeft, Mail,
  MailOpen, Inbox, Archive, Trash2, MoreVertical, RefreshCw, CheckCheck,
  TrendingUp, UserCheck, Clock3, ReceiptText, Printer, Eye, EyeOff
} from 'lucide-react';
import './index.css';

const API = import.meta.env.PROD ? '' : (import.meta.env.VITE_API_URL || '');
const SOCKET_API = import.meta.env.VITE_API_URL || (import.meta.env.PROD ? 'https://lofa-election.onrender.com' : '');
const safeText = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const statusClass = value => safeText(value).toLowerCase().replaceAll(' ', '-');
const publicSeoPages = {
  '/': {
    title: 'Lofa Students Association Elections | Official Information',
    description: 'Official Lofa Students Association election information, approved candidates, election timetable, and certified results.',
  },
  '/public/about': {
    title: 'About the Election | Lofa Students Association',
    description: 'Learn how the Lofa Students Association election system supports scheduled registration, candidate applications, identity-verified voting, and certified results.',
  },
  '/public/candidates': {
    title: 'Approved Candidates | Lofa Students Association Elections',
    description: 'Review candidates approved for Lofa Students Association electoral positions.',
  },
  '/public/timetable': {
    title: 'Election Timetable | Lofa Students Association',
    description: 'View official membership registration, candidate nomination, and voting dates for Lofa Students Association elections.',
  },
  '/public/final-results': {
    title: 'Final Results | Lofa Students Association Elections',
    description: 'View certified Lofa Students Association election results after they are verified and published.',
  },
  '/public/contact': {
    title: 'Contact the Election Committee | Lofa Students Association',
    description: 'Contact the Lofa Students Association Election Committee for official election support.',
  },
  '/public/register': {
    title: 'Member Registration | Lofa Students Association',
    description: 'Submit a membership application during the official Lofa Students Association registration period.',
    indexable: false,
  },
  '/public/candidate-registration': {
    title: 'Candidate Registration | Lofa Students Association',
    description: 'Verify eligibility and submit a candidate application for a Lofa Students Association election.',
    indexable: false,
  },
  '/public/candidate-status': {
    title: 'Track Candidate Application | Lofa Students Association',
    description: 'Privately check the status of a candidate application using its application ID.',
    indexable: false,
  },
  '/public/status': {
    title: 'Check Registration Status | Lofa Students Association',
    description: 'Privately check a membership application using its reference number.',
    indexable: false,
  },
  '/public/vote': {
    title: 'Secure Voting | Lofa Students Association',
    description: 'Identity-verified voting for eligible Lofa Students Association members.',
    indexable: false,
  },
  '/login': {
    title: 'Administrator Login | Lofa Students Association',
    description: 'Secure sign-in for Lofa Students Association election administrators.',
    indexable: false,
  },
  '/reset-password': {
    title: 'Reset Administrator Password | Lofa Students Association',
    description: 'Securely reset a Lofa Students Association administrator password.',
    indexable: false,
  },
  '/admin': {
    title: 'Election Administration | Lofa Students Association',
    description: 'Protected election administration portal.',
    indexable: false,
  },
  '/member': {
    title: 'Member Portal | Lofa Students Association',
    description: 'Protected Lofa Students Association member portal.',
    indexable: false,
  },
};

function setPageSeo(path, override = {}) {
  const isFinalDetail = /^\/public\/final\/[^/]+$/.test(path);
  const isPrivatePath = path.startsWith('/admin') || path.startsWith('/member') || path.startsWith('/login') || path.startsWith('/reset-password');
  const config = {
    title: 'Lofa Students Association Elections | Official Information',
    description: 'Official election information from the Lofa Students Association.',
    indexable: Boolean(publicSeoPages[path] && publicSeoPages[path].indexable !== false),
    ...publicSeoPages[path],
    ...(isFinalDetail ? {
      title: 'Certified Election Results | Lofa Students Association',
      description: 'Official certified results for a published Lofa Students Association election.',
      indexable: false,
    } : {}),
    ...(isPrivatePath ? {indexable:false} : {}),
    ...override,
  };
  const canonicalUrl = `https://lof-a-election.vercel.app${path === '/' ? '/' : path}`;
  document.title = config.title;
  const upsertMeta = (kind, key, content) => {
    const selector = `meta[${kind}="${key}"]`;
    let element = document.head.querySelector(selector);
    if (!element) {
      element = document.createElement('meta');
      element.setAttribute(kind, key);
      document.head.appendChild(element);
    }
    element.content = content;
  };
  upsertMeta('name', 'description', config.description);
  upsertMeta('name', 'robots', config.indexable ? 'index,follow' : 'noindex,nofollow');
  upsertMeta('property', 'og:type', 'website');
  upsertMeta('property', 'og:site_name', 'Lofa Students Association');
  upsertMeta('property', 'og:title', config.title);
  upsertMeta('property', 'og:description', config.description);
  upsertMeta('property', 'og:url', canonicalUrl);
  upsertMeta('name', 'twitter:card', 'summary');
  let canonical = document.head.querySelector('link[rel="canonical"]');
  if (config.indexable) {
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.rel = 'canonical';
      document.head.appendChild(canonical);
    }
    canonical.href = canonicalUrl;
  } else {
    canonical?.remove();
  }
}

const menu = [
  ['Dashboard', LayoutDashboard], ['Member Registration', Users], ['Candidate Registration', UserPlus],
  ['Position Management', BriefcaseBusiness], ['Election Management', CalendarDays],
  ['Election & Voting', Vote], ['Live Results', Activity], ['Final Results', Trophy],
  ['Contact Messages', Mail], ['Reports', FileText], ['Audit Logs', ShieldCheck], ['Settings', Settings],
];

function api(path, options = {}, { retryNetworkErrors = true } = {}) {
  const token = localStorage.getItem('lofa-token') || sessionStorage.getItem('lofa-token');
  const request = async attempt => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const r = await fetch(`${API}${path}`, {
        ...options,
        credentials: 'include',
        signal: controller.signal,
        headers: {
          ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...options.headers,
        },
      });
      clearTimeout(timeout);
      const data = r.status === 204 ? null : await r.json();
      if (r.status === 401 && data?.error === 'Invalid or expired session' && token) {
        for (const storage of [localStorage, sessionStorage]) {
          storage.removeItem('lofa-token');
          storage.removeItem('lofa-user');
        }
        window.location.replace('/login?session=expired');
      }
      if (!r.ok) throw new Error(data.error || 'Request failed');
      return data;
    } catch (error) {
      clearTimeout(timeout);
      if (!(error instanceof TypeError) && error?.name !== 'AbortError') {
        throw error;
      }
      if (retryNetworkErrors && attempt < 2 && (error.name === 'AbortError' || error instanceof TypeError)) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        return request(attempt + 1);
      }
      throw new Error('Cannot reach the server. Please wait a moment and try again.');
    }
  };
  return request(1);
}

function Logo() {
  return <div className="brand"><div className="crest flag-crest"><img src="/lofa-flag.png" alt="Lofa Students Association flag"/></div><div><strong>LOFA STUDENTS ASSOCIATION</strong><span>ONLINE ELECTION MANAGEMENT SYSTEM</span></div></div>;
}

function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [otpMode, setOtpMode] = useState(false);
  const [otpChallengeId, setOtpChallengeId] = useState('');
  const [otpDigits, setOtpDigits] = useState(Array(8).fill(''));
  const otpCode = otpDigits.join('');
  const otpInputRefs = useRef([]);
  const [loginSubmitting, setLoginSubmitting] = useState(false);
  const [otpSubmitting, setOtpSubmitting] = useState(false);
  const [resetMode, setResetMode] = useState(false);
  const [resetMessage, setResetMessage] = useState('');
  const [resetError, setResetError] = useState('');
  const [resetSubmitting, setResetSubmitting] = useState(false);
  const [error, setError] = useState(() => new URLSearchParams(window.location.search).get('session') === 'expired'
    ? 'Your session expired or is no longer valid. Please sign in again.'
    : '');
  const completeLogin = data => {
    if (!['admin','superadmin'].includes(data.user.role)) throw new Error('Only administrators can sign in.');
    localStorage.setItem('lofa-token', data.token);
    localStorage.setItem('lofa-user', JSON.stringify(data.user));
    sessionStorage.setItem('lofa-token', data.token);
    sessionStorage.setItem('lofa-user', JSON.stringify(data.user));
    window.location.assign('/admin');
  };
  const updateOtpDigits = (index, value) => {
    const digits = value.replace(/\D/g, '');
    if (!digits) {
      const next = [...otpDigits];
      next[index] = '';
      setOtpDigits(next);
      return;
    }
    const start = digits.length >= 8 ? 0 : index;
    const next = [...otpDigits];
    digits.slice(0, 8 - start).split('').forEach((digit, offset) => {
      next[start + offset] = digit;
    });
    setOtpDigits(next);
    const nextIndex = Math.min(start + digits.length, 7);
    otpInputRefs.current[nextIndex]?.focus();
  };
  const handleOtpKeyDown = (index, event) => {
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      otpInputRefs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < 7) {
      event.preventDefault();
      otpInputRefs.current[index + 1]?.focus();
    } else if (event.key === 'Backspace' && !otpDigits[index] && index > 0) {
      const next = [...otpDigits];
      next[index - 1] = '';
      setOtpDigits(next);
      otpInputRefs.current[index - 1]?.focus();
    }
  };
  const handleOtpPaste = (index, event) => {
    const digits = event.clipboardData.getData('text').replace(/\D/g, '');
    if (!digits) return;
    event.preventDefault();
    updateOtpDigits(index, digits);
  };
  const submit = async e => {
    e.preventDefault();
    setLoginSubmitting(true);
    setError('');
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      if (data.requiresOtp) {
        setOtpChallengeId(data.challengeId);
        setOtpDigits(Array(8).fill(''));
        setPassword('');
        setOtpMode(true);
        return;
      }
      completeLogin(data);
    } catch (err) { setError(err.message); }
    finally { setLoginSubmitting(false); }
  };
  const verifyLoginOtp = async event => {
    event.preventDefault();
    setOtpSubmitting(true);
    setError('');
    try {
      const data = await api('/api/auth/login/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ challengeId: otpChallengeId, code: otpCode }),
      }, { retryNetworkErrors: false });
      completeLogin(data);
    } catch (err) { setError(err.message); }
    finally { setOtpSubmitting(false); }
  };
  const requestPasswordReset = async event => {
    event.preventDefault();
    setResetError('');
    setResetMessage('');
    setResetSubmitting(true);
    try {
      const result = await api('/api/auth/password-reset/request', {
        method: 'POST',
        body: JSON.stringify({ email }),
      }, { retryNetworkErrors: false });
      setResetMessage(result.message);
    } catch (err) {
      setResetError(err.message);
    } finally {
      setResetSubmitting(false);
    }
  };
  const enterResetMode = () => {
    setResetMode(true);
    setResetError('');
    setResetMessage('');
  };
  return <><PublicBrand/><main className="login-page public-login-page"><form className="login-card" onSubmit={resetMode?requestPasswordReset:otpMode?verifyLoginOtp:submit}>
    <div className="login-logo"><div className="crest large flag-crest"><img src="/lofa-flag.png" alt="Lofa Students Association flag"/></div><h1>LOFA STUDENTS ASSOCIATION</h1><p>ONLINE ELECTION MANAGEMENT SYSTEM</p></div>
    <h2>{resetMode?'Reset Administrator Password':otpMode?'Verify Your Email':'Administrator Login'}</h2>
    {resetMode?<>
      <p className="login-help">Enter your administrator email and we will send a secure password reset link if the account exists.</p>
      {resetError&&<div className="alert error" role="alert">{resetError}</div>}
      {resetMessage&&<div className="status-result" role="status">{resetMessage}</div>}
      <label>Administrator email<input type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} required /></label>
      <button className="primary full" type="submit" disabled={resetSubmitting}>{resetSubmitting?'Sending...':'Send Reset Link'}</button>
      <button className="login-reset-link" type="button" onClick={()=>setResetMode(false)}>Back to Sign In</button>
    </>:otpMode?<>
      <p className="login-help">Enter the 8-digit code sent to {email}. It expires in 5 minutes. To get a new code, go back and sign in again.</p>
      {error&&<div className="alert error" role="alert">{error}</div>}
      <fieldset className="otp-code-fieldset">
        <legend>8-digit verification code</legend>
        <div className="otp-code-boxes">
          {otpDigits.map((digit, index) => <input
            key={index}
            ref={element => { otpInputRefs.current[index] = element; }}
            type="password"
            inputMode="numeric"
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            maxLength={index === 0 ? 8 : 1}
            aria-label={`Verification code digit ${index + 1} of 8`}
            value={digit}
            onChange={event => updateOtpDigits(index, event.target.value)}
            onKeyDown={event => handleOtpKeyDown(index, event)}
            onPaste={event => handleOtpPaste(index, event)}
            required={index === 0}
          />)}
        </div>
      </fieldset>
      <button className="primary full" type="submit" disabled={otpSubmitting||otpCode.length!==8}>{otpSubmitting?'Verifying...':'Verify & Sign In'}</button>
      <button className="login-reset-link" type="button" onClick={()=>{setOtpMode(false);setOtpChallengeId('');setOtpDigits(Array(8).fill(''));setError('');}}>Back to Sign In</button>
    </>:<>
      {error&&<div className="alert error" role="alert">{error}</div>}
      <label>Administrator email<input type="email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required /></label>
      <label>Password<div className="login-password-field"><input type={showPassword?'text':'password'} autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required /><button type="button" className="login-password-toggle" aria-label={showPassword?'Hide password':'Show password'} aria-pressed={showPassword} onClick={()=>setShowPassword(visible=>!visible)}>{showPassword?<EyeOff/>:<Eye/>}</button></div></label>
      <button className="primary full" type="submit" disabled={loginSubmitting}>{loginSubmitting?'Signing in...':'Sign In'}</button>
      <button className="login-reset-link" type="button" onClick={enterResetMode}>Forgot Password?</button>
    </>}
  </form></main><PublicFooter/></>;
}

function PasswordReset() {
  const token = new URLSearchParams(window.location.search).get('token') || '';
  const [password,setPassword]=useState('');
  const [confirmation,setConfirmation]=useState('');
  const [error,setError]=useState('');
  const [complete,setComplete]=useState(false);
  const [submitting,setSubmitting]=useState(false);
  const submit=async event=>{
    event.preventDefault();
    setError('');
    if(password!==confirmation){
      setError('The passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      await api('/api/auth/password-reset',{method:'POST',body:JSON.stringify({token,password})},{retryNetworkErrors:false});
      setComplete(true);
    } catch(err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };
  return <><PublicBrand/><main className="login-page public-login-page"><section className="login-card">
    <div className="login-logo"><div className="crest large flag-crest"><img src="/lofa-flag.png" alt="Lofa Students Association flag"/></div><h1>LOFA STUDENTS ASSOCIATION</h1><p>ONLINE ELECTION MANAGEMENT SYSTEM</p></div>
    <h2>Reset Administrator Password</h2>
    {complete?<><div className="status-result" role="status">Your password has been updated. Sign in with your new password.</div><button className="primary full" type="button" onClick={()=>window.location.assign('/login')}>Back to Sign In</button></>:!token?<><div className="alert error" role="alert">This reset link is missing or invalid. Request a new link from the login page.</div><button className="secondary full" type="button" onClick={()=>window.location.assign('/login')}>Back to Sign In</button></>:<form className="password-reset-form" onSubmit={submit}>
      {error&&<div className="alert error" role="alert">{error}</div>}
      <label>New password<input type="password" autoComplete="new-password" minLength={8} value={password} onChange={event=>setPassword(event.target.value)} required/></label>
      <label>Confirm new password<input type="password" autoComplete="new-password" minLength={8} value={confirmation} onChange={event=>setConfirmation(event.target.value)} required/></label>
      <button className="primary full" type="submit" disabled={submitting}>{submitting?'Updating...':'Update Password'}</button>
    </form>}
  </section></main><PublicFooter/></>;
}

function Modal({ title, onClose, children }) {
  return <div className="modal-backdrop"><div className="modal"><div className="modal-head"><h3>{title}</h3><button className="icon-button" onClick={onClose}><X /></button></div>{children}</div></div>;
}

function PageHeader({ title, subtitle, action, className = '' }) {
  return <div className={`page-header ${className}`}><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action}</div>;
}

function Dashboard({ setPage }) {
  const [stats, setStats] = useState(null);
  const [elections, setElections] = useState([]);
  useEffect(() => {
    api('/api/dashboard').then(data => setStats(data && typeof data === 'object' ? data : null)).catch(() => setStats(null));
    api('/api/elections').then(data => setElections(Array.isArray(data) ? data : [])).catch(() => setElections([]));
  }, []);
  const cards = stats ? [
    ['Total Registered Members', stats.totalMembers, Users, 'blue'], ['Approved Candidates', stats.approvedCandidates, UserCheck, 'green'],
    ['Active Elections', stats.activeElections, CalendarDays, 'blue'], ['Total Votes Cast', stats.totalVotes, Vote, 'orange'],
    ['Voter Turnout', stats.turnout, TrendingUp, 'green'], ['Pending Approvals', stats.pendingMembers + stats.pendingCandidates, Clock3, 'orange'],
  ] : [];
  return <>
    <PageHeader title="Dashboard" subtitle="Election overview and key activity" />
    <div className="stat-grid">{cards.map(([label, value, Icon, color]) => <div className="stat-card" key={label}><div className={`stat-icon ${color}`}><Icon /></div><div><span>{label}</span><strong>{value}</strong></div></div>)}</div>
    <div className="dashboard-grid">
      <section className="panel"><div className="panel-title"><h3>Election Overview</h3><button className="text-button" onClick={() => setPage('Election Management')}>View all <ChevronRight /></button></div>
        {elections.map(e => <div className="election-row" key={e.id}><div><b>{safeText(e.name)}</b><span>{safeText(e.status)} · {Array.isArray(e.positions) ? e.positions.length : 0} positions</span></div><span className={`status ${statusClass(e.status)}`}>{safeText(e.status)}</span></div>)}
      </section>
      <section className="panel"><div className="panel-title"><h3>Quick Navigation</h3></div><div className="quick-grid">
        <button onClick={() => setPage('Member Registration')}><Users /><span>Members</span></button>
        <button onClick={() => setPage('Candidate Registration')}><UserPlus /><span>Candidates</span></button>
        <button onClick={() => setPage('Election & Voting')}><Vote /><span>Ballot</span></button>
        <button onClick={() => setPage('Live Results')}><Activity /><span>Live Results</span></button>
      </div></section>
    </div>
  </>;
}

function DataTable({ columns, rows, empty = 'No records found', headerAction = null }) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const columnKey=column=>typeof column==='string'?column:column.key;
  const columnLabel=column=>typeof column==='string'?column:column.label;
  return <div className="table-wrap"><table><thead><tr>{columns.map(column=><th key={columnKey(column)}>{headerAction&&columnKey(column)==='actions'?<div className="table-header-action"><span>{columnLabel(column)}</span>{headerAction}</div>:columnLabel(column)}</th>)}</tr></thead><tbody>
    {safeRows.length ? safeRows.map((row, i) => <tr key={row?.id || i}>{columns.map(column=><td key={columnKey(column)} data-label={columnLabel(column)}>{row?.[columnKey(column)] ?? '—'}</td>)}</tr>) : <tr><td className="empty" colSpan={columns.length}>{empty}</td></tr>}
  </tbody></table></div>;
}

function CandidateImagePreview({ document, alt, kind, onClick, fallbackLabel }) {
  const [src,setSrc]=useState('');
  const [loadError,setLoadError]=useState('');
  useEffect(()=>{
    if(!document?.url)return;
    let active=true;
    let objectUrl;
    const controller=new AbortController();
    const token=localStorage.getItem('lofa-token')||sessionStorage.getItem('lofa-token');
    fetch(`${API}${document.url}`,{headers:token?{Authorization:`Bearer ${token}`}:{},credentials:'include',signal:controller.signal})
      .then(response=>{
        if(!response.ok)throw new Error(`Could not load ${alt}.`);
        return response.blob();
      })
      .then(blob=>{
        if(!active)return;
        objectUrl=URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(error=>{
        if(active&&error.name!=='AbortError')setLoadError(error.message);
      });
    return()=>{
      active=false;
      controller.abort();
      if(objectUrl)URL.revokeObjectURL(objectUrl);
    };
  },[document?.url,alt]);
  if(loadError)return <div className="candidate-media-fallback"><span role="status" title={loadError}>Preview unavailable.</span><button type="button" className="document-view-button" onClick={onClick}>{fallbackLabel}</button></div>;
  if(!src)return <span className="candidate-media-loading" aria-label={`Loading ${alt}`}>Loading...</span>;
  return <button type="button" className={`candidate-media-preview ${kind}`} aria-label={`View full-size ${alt}`} onClick={onClick}><img src={src} alt={alt} loading="lazy" decoding="async"/></button>;
}

function Members() {
  const [rows, setRows] = useState([]), [q, setQ] = useState(''), [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null), [error, setError] = useState('');
  const [openRegistrationElections,setOpenRegistrationElections]=useState([]);
  const [submitting, setSubmitting] = useState(false);
  const emptyForm={ name:'', membershipId:'', gender:'', dateOfBirth:'', phone:'', email:'', county:'', district:'', institution:'', course:'', year:'', status:'Approved', electionId:'' };
  const load = () => api(`/api/members?q=${encodeURIComponent(q)}`).then(data => setRows(Array.isArray(data) ? data : [])).catch(() => setRows([]));
  useEffect(() => { load();api('/api/public/timetable').then(data=>setOpenRegistrationElections((data.elections||[]).filter(election=>election.schedules?.registration?.status==='Open'))).catch(()=>setOpenRegistrationElections([])); }, []);
  const [form, setForm] = useState(emptyForm);
  const submit = e => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    const request=editing
      ? api(`/api/members/${editing.id}`,{method:'PUT',body:JSON.stringify(form)})
      : api('/api/members',{method:'POST',body:JSON.stringify({...form,electionId:Number(form.electionId)})});
    request.then(()=>{setOpen(false);setEditing(null);setForm(emptyForm);load();})
      .catch(err=>setError(err.message))
      .finally(()=>setSubmitting(false));
  };
  const editMember=row=>{
    setEditing(row);
    setForm({
      name:safeText(row.name),membershipId:safeText(row.membershipId),gender:safeText(row.gender),
      dateOfBirth:safeText(row.dateOfBirth).slice(0,10),phone:safeText(row.phone),email:safeText(row.email),county:safeText(row.county),
      district:safeText(row.district),institution:safeText(row.institution),
      course:safeText(row.course),year:safeText(row.year),status:safeText(row.status)||'Approved'
    });
    setError('');
    setOpen(true);
  };
  const closeModal=()=>{setOpen(false);setEditing(null);setForm({...emptyForm,electionId:openRegistrationElections[0]?String(openRegistrationElections[0].id):''});setError('');};
  const updateStatus=(row,status)=>{
    api(`/api/members/${row.id}`,{method:'PUT',body:JSON.stringify({status})})
      .then(load).catch(err=>alert(err.message));
  };
  const requestCorrection=row=>{
    const correction=window.prompt(`What corrections are required for ${safeText(row.name)}?`);
    if(!correction||!correction.trim())return;
    api(`/api/members/${row.id}`,{method:'PUT',body:JSON.stringify({status:'Correction Required',correction:correction.trim()})})
      .then(load).catch(err=>alert(err.message));
  };
  const deleteMember=row=>{
    const confirmed=window.confirm(`Permanently delete deactivated member ${safeText(row.name)}? Candidate and election records will be retained.`);
    if(!confirmed)return;
    api(`/api/members/${row.id}`,{method:'DELETE'})
      .then(load).catch(err=>alert(err.message));
  };
  return <>
    <section className="panel member-registration-panel"><div className="toolbar"><div className="search-box"><Search /><input value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === 'Enter' && load()} placeholder="Search name, ID or county" /><button onClick={load}>Search</button></div><button className="secondary"><Download /> Export</button></div>
      <DataTable columns={[
        {key:'name',label:'Name'},
        {key:'membershipId',label:'Membership ID'},
        {key:'dateOfBirth',label:'Date of Birth'},
        {key:'county',label:'County'},
        {key:'institution',label:'Institution'},
        {key:'status',label:'Status'},
        {key:'actions',label:'Actions'},
      ]} headerAction={<button type="button" className="primary register-member-header-button" onClick={()=>setOpen(true)}><Plus/>Register Member</button>} rows={rows.map(r=>({
        ...r,
        status:<span className={`badge ${statusClass(r.status)}`}>{safeText(r.status)}</span>,
        actions:<div className="row-actions">
          <button title="Edit member" onClick={()=>editMember(r)}>Edit</button>
          {(r.status==='Pending'||r.status==='Correction Required')&&<>
            <button className="approve-button" title="Approve member" onClick={()=>updateStatus(r,'Approved')}>Approve</button>
            <button title="Request corrections" onClick={()=>requestCorrection(r)}>Corrections</button>
            <button className="reject-button" title="Reject member" onClick={()=>{if(window.confirm(`Reject ${safeText(r.name)}?`))updateStatus(r,'Rejected');}}>Reject</button>
          </>}
          {r.status==='Deactivated'
            ? <><button title="Reactivate member" onClick={()=>updateStatus(r,'Approved')}>Reactivate</button><button className="reject-button" title="Delete deactivated member" onClick={()=>deleteMember(r)}>Delete</button></>
            : <button className="deactivate-button" title="Deactivate member" onClick={()=>{if(window.confirm(`Deactivate ${safeText(r.name)}?`))updateStatus(r,'Deactivated');}}>Deactivate</button>}
        </div>
      }))} />
    </section>
    {open && <Modal title={editing?'Edit Member':'Register New Member'} onClose={closeModal}><form className="form-grid" onSubmit={submit}>
      {error&&<div className="alert error span-2">{error}</div>}
      {!editing&&<label className="span-2">Election<select required value={form.electionId} onChange={event=>setForm({...form,electionId:event.target.value})}><option value="">Select an election with open member registration</option>{openRegistrationElections.map(election=><option key={election.id} value={election.id}>{safeText(election.name)}</option>)}</select></label>}
      {[['name','Full name'],['membershipId','Membership ID (optional)']].map(([key,label]) => <label key={key}>{label}<input value={form[key]} onChange={e => setForm({...form,[key]:e.target.value})} required={key !== 'membershipId'} /></label>)}
      <label>Date of birth<input type="date" value={form.dateOfBirth} onChange={e=>setForm({...form,dateOfBirth:e.target.value})} required/></label>
      {['phone','email','county','district','institution','course','year'].map(key=><label key={key}>{({phone:'Phone number',email:'Email address',county:'County',district:'District',institution:'Institution',course:'Course of study',year:'Year of study'})[key]}<input value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})} required={['phone','email','county','institution'].includes(key)}/></label>)}
      <label>Gender<select value={form.gender} onChange={e => setForm({...form,gender:e.target.value})}><option value="">Select</option><option>Male</option><option>Female</option></select></label>
      {editing&&<label>Status<select value={form.status} onChange={e=>setForm({...form,status:e.target.value})}><option>Pending</option><option>Approved</option><option>Correction Required</option><option>Rejected</option><option>Deactivated</option></select></label>}
      <div className="form-actions"><button type="button" className="secondary" onClick={closeModal}>Cancel</button><button className="primary" type="submit" disabled={submitting}>{submitting?(editing?'Saving...':'Registering...'):(editing?'Save Changes':'Register Member')}</button></div>
    </form></Modal>}
  </>;
}

function Candidates() {
  const [rows,setRows]=useState([]), [positions,setPositions]=useState([]), [open,setOpen]=useState(false),[candidateElections,setCandidateElections]=useState([]);
  const [form,setForm]=useState({electionId:'',name:'',membershipId:'',positionId:'',phone:'',email:'',partyName:'',biography:'',manifesto:''});
  const [documents,setDocuments]=useState([]);
  const [partyLogo,setPartyLogo]=useState(null), [candidatePhoto,setCandidatePhoto]=useState(null);
  const [declaration,setDeclaration]=useState(false);
  const load=()=>Promise.all([api('/api/candidates'),api('/api/positions'),api('/api/public/timetable')]).then(([c,p,timetable])=>{setRows(Array.isArray(c)?c:[]);setPositions(Array.isArray(p)?p:[]);setCandidateElections((timetable.elections||[]).filter(election=>election.schedules?.candidate?.status==='Open'))}).catch(()=>{setRows([]);setPositions([]);setCandidateElections([])});
  useEffect(() => { load(); }, []);
  const submit=e=>{
    e.preventDefault();
    if(!declaration) return alert('You must accept the candidate declaration.');
    const body=new FormData();
    Object.entries({...form,electionId:Number(form.electionId),positionId:Number(form.positionId),declaration:'true'}).forEach(([key,value])=>body.append(key,String(value)));
    Array.from(documents).forEach(file=>body.append('documents',file));
    if(partyLogo)body.append('partyLogo',partyLogo);
    if(candidatePhoto)body.append('candidatePhoto',candidatePhoto);
    api('/api/candidates',{method:'POST',body,headers:{}}).then(()=>{setOpen(false);setDocuments([]);setPartyLogo(null);setCandidatePhoto(null);setDeclaration(false);load()}).catch(err=>alert(err.message));
  };
  const setCandidateAction=(row,action)=>{
    if(!action)return;
    if(action==='Delete'){
      if(!window.confirm(`Permanently delete ${safeText(row.name)} and their application documents?`))return;
      api(`/api/candidates/${row.id}`,{method:'DELETE'})
        .then(load).catch(err=>alert(err.message));
      return;
    }
    if(action==='Correction Required'){
      const correction=window.prompt(`What corrections are required for ${safeText(row.name)}?`);
      if(!correction||!correction.trim())return;
      api(`/api/candidates/${row.id}`,{method:'PUT',body:JSON.stringify({status:action,correction:correction.trim()})})
        .then(load).catch(err=>alert(err.message));
      return;
    }
    if(action==='Rejected'||action==='Disqualified'){
      if(!window.confirm(`${action==='Disqualified'?'Disqualify':'Reject'} ${safeText(row.name)}?`))return;
    }
    api(`/api/candidates/${row.id}`,{method:'PUT',body:JSON.stringify({status:action})})
      .then(load).catch(err=>alert(err.message));
  };
  const viewDocument=async document=>{
    const token=localStorage.getItem('lofa-token')||sessionStorage.getItem('lofa-token');
    const response=await fetch(`${API}${document.url}`,{headers:token?{Authorization:`Bearer ${token}`}:{},credentials:'include'});
    if(!response.ok) {
      let message='Could not download supporting document.';
      try {
        const data=await response.json();
        if(data.error) message=data.error;
      } catch {}
      throw new Error(message);
    }
    const blob=await response.blob();
    const objectUrl=URL.createObjectURL(blob);
    const opened=window.open(objectUrl,'_blank','noopener,noreferrer');
    if(!opened) window.location.assign(objectUrl);
    window.setTimeout(()=>URL.revokeObjectURL(objectUrl),60000);
  };
  return <>
    <section className="panel candidate-registration-panel"><DataTable columns={[
      {key:'applicationId',label:'Application ID'},
      {key:'name',label:'Name'},
      {key:'membershipId',label:'Membership ID'},
      {key:'position',label:'Position'},
      {key:'partyName',label:'Party Name'},
      {key:'partyLogo',label:'Party Logo'},
      {key:'candidatePhoto',label:'Candidate Photo'},
      {key:'status',label:'Status'},
      {key:'documents',label:'Documents'},
      {key:'actions',label:'Actions'},
    ]} headerAction={<button type="button" className="primary register-member-header-button" onClick={()=>setOpen(true)}><Plus/>Add Candidate</button>} rows={rows.map(r=>({...r,applicationId:safeText(r.applicationId)||'—',partyName:safeText(r.partyName)||'—',partyLogo:r.partyLogo?<CandidateImagePreview key={r.partyLogo.url} document={r.partyLogo} alt={`${safeText(r.partyName)||'Party'} logo`} kind="party-logo" fallbackLabel="View logo" onClick={()=>viewDocument(r.partyLogo).catch(err=>alert(err.message))}/>: '—',candidatePhoto:r.candidatePhoto?<CandidateImagePreview key={r.candidatePhoto.url} document={r.candidatePhoto} alt={`${safeText(r.name)} candidate photo`} kind="candidate-photo" fallbackLabel="View photo" onClick={()=>viewDocument(r.candidatePhoto).catch(err=>alert(err.message))}/>: '—',status:<span className={`badge ${statusClass(r.status)}`}>{safeText(r.status)}</span>,documents:Array.isArray(r.documents)&&r.documents.length?<div className="candidate-document-actions">{r.documents.map((d,i)=><button className="document-view-button" key={d.url||i} onClick={()=>viewDocument(d).catch(err=>alert(err.message))}>View Document</button>)}</div>:'—',actions:<select className="candidate-action-select" value="" onChange={e=>setCandidateAction(r,e.target.value)}><option value="">Actions</option><option value="Approved">Approve</option><option value="Rejected">Reject</option><option value="Correction Required">Request Correction</option><option value="Disqualified">Disqualify</option><option value="Delete">Delete Candidate</option></select>}))} /></section>
    {open&&<Modal title="Candidate Nomination" onClose={()=>setOpen(false)}><form className="form-grid" onSubmit={submit}>
      <label className="span-2">Election<select required value={form.electionId} onChange={event=>setForm({...form,electionId:event.target.value})}><option value="">Select an election with open candidate registration</option>{candidateElections.map(election=><option key={election.id} value={election.id}>{safeText(election.name)}</option>)}</select></label>
      <label>Candidate full name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required/></label>
      <label>Membership ID<input value={form.membershipId} onChange={e=>setForm({...form,membershipId:e.target.value})} required/></label>
      <label>Position<select value={form.positionId} onChange={e=>setForm({...form,positionId:e.target.value})} required><option value="">Select position</option>{positions.map(p=><option value={p?.id} key={p?.id}>{safeText(p?.name)}</option>)}</select></label>
      <label>Phone<input value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label>
      <label>Email<input type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label>
      <label>Party name<input value={form.partyName} onChange={e=>setForm({...form,partyName:e.target.value})}/></label>
      <label>Party logo (JPG/PNG)<input type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" onChange={e=>setPartyLogo(e.target.files?.[0]||null)}/></label>
      <label>Candidate photo (JPG/PNG)<input type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" onChange={e=>setCandidatePhoto(e.target.files?.[0]||null)}/></label>
      <label className="span-2">Biography<textarea value={form.biography} onChange={e=>setForm({...form,biography:e.target.value})}/></label>
      <label className="span-2">Manifesto<textarea value={form.manifesto} onChange={e=>setForm({...form,manifesto:e.target.value})}/></label>
      <label className="span-2">Supporting documents <input type="file" accept=".pdf,.jpg,.jpeg,.png" multiple onChange={e=>setDocuments(e.target.files)} /></label>
      <label className="span-2 declaration"><input type="checkbox" checked={declaration} onChange={e=>setDeclaration(e.target.checked)} /> I declare that the information provided is true and complete.</label>
      <div className="form-actions"><button type="button" className="secondary" onClick={()=>setOpen(false)}>Cancel</button><button className="primary">Submit Nomination</button></div>
    </form></Modal>}
  </>;
}

function Positions() {
  const [rows,setRows]=useState([]);
  const [open,setOpen]=useState(false);
  const [editingId,setEditingId]=useState(null);
  const [form,setForm]=useState({name:'',order:1,selection:'One candidate',status:'Active'});
  const load=()=>api('/api/positions').then(data=>setRows(Array.isArray(data)?data:[])).catch(()=>setRows([]));
  useEffect(() => { load(); }, []);
  const closeModal=()=>{setOpen(false);setEditingId(null);setForm({name:'',order:rows.length+1,selection:'One candidate',status:'Active'});};
  const edit=row=>{setEditingId(row.id);setForm({name:row.name,order:row.order,selection:row.selection,status:row.status});setOpen(true);};
  const submit=async e=>{
    e.preventDefault();
    try {
      await api(editingId?`/api/positions/${editingId}`:'/api/positions',{
        method:editingId?'PUT':'POST',
        body:JSON.stringify({...form,order:Number(form.order)}),
      });
      closeModal();
      await load();
    } catch(error) {
      alert(error.message);
    }
  };
  const remove=async row=>{
    if(!window.confirm(`Delete the position "${safeText(row.name)}"?`))return;
    try {
      await api(`/api/positions/${row.id}`,{method:'DELETE'});
      await load();
    } catch(error) {
      alert(error.message);
    }
  };
  return <><section className="panel position-management-panel"><DataTable columns={[
    {key:'order',label:'Order'},
    {key:'name',label:'Name'},
    {key:'selection',label:'Selection'},
    {key:'status',label:'Status'},
    {key:'actions',label:'Actions'},
  ]} headerAction={<button type="button" className="primary register-member-header-button" onClick={()=>{setForm({name:'',order:rows.length+1,selection:'One candidate',status:'Active'});setEditingId(null);setOpen(true);}}><Plus/>Add Position</button>} rows={rows.map(r=>({id:r.id,order:r.order,name:r.name,selection:r.selection,status:<span className={`badge ${statusClass(r.status)}`}>{r.status}</span>,actions:<div className="row-actions"><button onClick={()=>edit(r)}>Edit</button><button className="reject-button" onClick={()=>remove(r)}>Delete</button></div>}))}/></section>{open&&<Modal title={editingId?'Edit Position':'Create Position'} onClose={closeModal}><form className="form-grid" onSubmit={submit}><label className="span-2">Position title<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required/></label><label>Display order<input type="number" min="1" value={form.order} onChange={e=>setForm({...form,order:e.target.value})} required/></label><label>Candidate selection<select value={form.selection} onChange={e=>setForm({...form,selection:e.target.value})}><option>One candidate</option><option>Multiple candidates</option></select></label><label>Status<select value={form.status} onChange={e=>setForm({...form,status:e.target.value})}><option>Active</option><option>Inactive</option></select></label><div className="form-actions"><button type="button" className="secondary" onClick={closeModal}>Cancel</button><button className="primary">{editingId?'Save Changes':'Create Position'}</button></div></form></Modal>}</>;
}

function Elections() {
  const [rows,setRows]=useState([]),[open,setOpen]=useState(false),[editingElection,setEditingElection]=useState(null),[form,setForm]=useState({name:'',startDate:'',endDate:'',testOnly:false});
  const [developmentMode,setDevelopmentMode]=useState(false);
  const [schedules,setSchedules]=useState({});
  const [selectedElectionIds,setSelectedElectionIds]=useState({registration:'',candidate:'',preparationVoting:''});
  const [scheduleForms,setScheduleForms]=useState({registration:{},candidate:{},preparation:{},voting:{}});
  const [scheduleDirty,setScheduleDirty]=useState({});
  const [scheduleExpanded,setScheduleExpanded]=useState({});
  const [scheduleFeedback,setScheduleFeedback]=useState({});
  const [scheduleSaving,setScheduleSaving]=useState({});
  const [scheduleEditing,setScheduleEditing]=useState({});
  const [extensionStage,setExtensionStage]=useState('');
  const [extensionElectionId,setExtensionElectionId]=useState('');
  const [extensionForm,setExtensionForm]=useState({closeDate:'',closeTime:''});
  const [extensionError,setExtensionError]=useState('');
  const [extensionSaving,setExtensionSaving]=useState(false);
  const [scheduleLoadError,setScheduleLoadError]=useState('');
  const [reviewElection,setReviewElection]=useState(null);
  const [reviewData,setReviewData]=useState(null);
  const [reviewError,setReviewError]=useState('');
  const [reviewBusy,setReviewBusy]=useState(false);
  const scheduleCardRefs=useRef({});
  const load=()=>api('/api/elections').then(data=>setRows(Array.isArray(data)?data:[])).catch(()=>setRows([]));
  const loadSchedules=()=>api('/api/election-schedules').then(data=>{if(data&&typeof data==='object')setSchedules(data);}).catch(error=>setScheduleLoadError(error.message));
  const displayElectionNumber=electionId=>rows.findIndex(election=>String(election.id)===String(electionId))+1;
  const electionOptionLabel=election=>`${safeText(election.name)} · No. ${displayElectionNumber(election.id)}`;
  useEffect(() => { load();loadSchedules(); }, []);
  useEffect(()=>{const timer=setInterval(()=>{load();loadSchedules();},30000);return()=>clearInterval(timer);},[]);
  useEffect(()=>{api('/api/settings').then(data=>setDevelopmentMode(data.developmentMode===true)).catch(()=>setDevelopmentMode(false));},[]);
  const scheduleGroup=stage=>stage==='preparation'||stage==='voting'?'preparationVoting':stage;
  const selectedElectionId=stage=>selectedElectionIds[scheduleGroup(stage)]||'';
  const toggleScheduleForm=group=>setScheduleExpanded(current=>({...current,[group]:!current[group]}));
  useEffect(()=>{
    if(!rows.length)return;
    const firstId=String(rows[0].id);
    const rowIds=new Set(rows.map(election=>String(election.id)));
    setSelectedElectionIds(current=>Object.fromEntries(
      Object.keys(current).map(group=>[group,rowIds.has(current[group])?current[group]:firstId]),
    ));
  },[rows]);
  const selectScheduleElection=(group,electionId)=>{
    setSelectedElectionIds(current=>({...current,[group]:electionId}));
    const stages=group==='preparationVoting'?['preparation','voting']:[group];
    setScheduleDirty(current=>({...current,...Object.fromEntries(stages.map(stage=>[stage,false]))}));
  };
  useEffect(()=>{
    setScheduleForms(current=>({
      ...current,
      registration:scheduleDirty.registration?current.registration:schedules[selectedElectionIds.registration]?.registration||current.registration,
      candidate:scheduleDirty.candidate?current.candidate:schedules[selectedElectionIds.candidate]?.candidate||current.candidate,
      preparation:scheduleDirty.preparation?current.preparation:schedules[selectedElectionIds.preparationVoting]?.preparation||current.preparation,
      voting:scheduleDirty.voting?current.voting:schedules[selectedElectionIds.preparationVoting]?.voting||current.voting,
    }));
  },[selectedElectionIds,schedules,scheduleDirty]);
  const changeSchedule=(stage,field,value)=>{
    setScheduleForms(current=>({...current,[stage]:{...current[stage], [field]:value}}));
    setScheduleDirty(current=>({...current,[stage]:true}));
    const feedbackKey=scheduleGroup(stage)==='preparationVoting'?'preparationVoting':stage;
    setScheduleFeedback(current=>({...current,[feedbackKey]:null}));
  };
  const hasScheduleDates=schedule=>Boolean(schedule?.openDate&&schedule?.closeDate);
  const hasValidScheduleRange=schedule=>{
    if(!hasScheduleDates(schedule))return false;
    const opening=`${schedule.openDate}T${schedule.openTime||'00:00'}`;
    const closing=`${schedule.closeDate}T${schedule.closeTime||'23:59'}`;
    return opening<closing;
  };
  const saveSchedule=async stage=>{
    const electionId=selectedElectionId(stage);
    if(!electionId)return;
    if(!hasScheduleDates(scheduleForms[stage])){
      setScheduleFeedback(current=>({...current,[stage]:{error:'Enter opening and closing dates before saving.'}}));
      return;
    }
    if(!hasValidScheduleRange(scheduleForms[stage])){
      setScheduleFeedback(current=>({...current,[stage]:{error:'Closing date and time must be later than the opening date and time.'}}));
      return;
    }
    setScheduleSaving(current=>({...current,[stage]:true}));
    setScheduleFeedback(current=>({...current,[stage]:null}));
    try {
      const data=await api(`/api/election-schedules/${stage}`,{method:'PUT',body:JSON.stringify({...scheduleForms[stage],electionId:Number(electionId)})});
      setSchedules(current=>({...current,[electionId]:{...current[electionId],[stage]:data}}));
      setScheduleForms(current=>({...current,[stage]:data}));
      setScheduleDirty(current=>({...current,[stage]:false}));
      setScheduleEditing(current=>({...current,[stage]:false}));
      const label=stage==='registration'?'Member registration':stage==='candidate'?'Candidate registration':'Election preparation and voting';
      const message=data.status==='Scheduled'&&data.openDate
        ? `${label} schedule saved. It will open ${data.openDate} at ${data.openTime||'00:00'} (${data.timezone==='Africa/Kigali'?'Rwanda time (Africa/Kigali)':data.timezone||'Rwanda time (Africa/Kigali)'}).`
        : `${label} schedule saved. Status: ${data.status}.`;
      setScheduleFeedback(current=>({...current,[stage]:{message}}));
      await load();
    } catch(error) {
      setScheduleFeedback(current=>({...current,[stage]:{error:error.message}}));
    } finally {
      setScheduleSaving(current=>({...current,[stage]:false}));
    }
  };
  const savePreparationVoting=async()=>{
    const electionId=selectedElectionId('preparation');
    if(!electionId)return;
    if(!hasScheduleDates(scheduleForms.preparation)||!hasScheduleDates(scheduleForms.voting)){
      setScheduleFeedback(current=>({...current,preparationVoting:{error:'Enter opening and closing dates for both periods before saving.'}}));
      return;
    }
    if(!hasValidScheduleRange(scheduleForms.preparation)||!hasValidScheduleRange(scheduleForms.voting)){
      setScheduleFeedback(current=>({...current,preparationVoting:{error:'Each closing date and time must be later than its opening date and time.'}}));
      return;
    }
    setScheduleSaving(current=>({...current,preparationVoting:true}));
    setScheduleFeedback(current=>({...current,preparationVoting:null}));
    try {
      const data=await api('/api/election-schedules/preparation-voting',{
        method:'PUT',
        body:JSON.stringify({
          electionId:Number(electionId),
          preparation:scheduleForms.preparation,
          voting:scheduleForms.voting,
        }),
      });
      setSchedules(current=>({...current,[electionId]:{...current[electionId],...data}}));
      setScheduleForms(current=>({...current,preparation:data.preparation,voting:data.voting}));
      setScheduleDirty(current=>({...current,preparation:false,voting:false}));
      setScheduleEditing(current=>({...current,preparation:false,voting:false}));
      setScheduleFeedback(current=>({...current,preparationVoting:{message:'Preparation and voting schedules saved.'}}));
      await load();
    } catch(error) {
      setScheduleFeedback(current=>({...current,preparationVoting:{error:error.message}}));
    } finally {
      setScheduleSaving(current=>({...current,preparationVoting:false}));
    }
  };
  const scheduleAction=async(stage,action,electionId=selectedElectionId(stage))=>{
    if(action==='reschedule'){
      const group=scheduleGroup(stage);
      selectScheduleElection(group,String(electionId));
      setScheduleExpanded(current=>({...current,[group]:true}));
      setScheduleEditing(current=>({...current,[stage]:true}));
      setScheduleFeedback(current=>({...current,[group==='preparationVoting'?group:stage]:{message:'Edit the schedule above, then save the new dates and times.'}}));
      requestAnimationFrame(()=>{
        const card=scheduleCardRefs.current[group==='preparationVoting'?'preparationVoting':stage];
        card?.scrollIntoView({behavior:'smooth',block:'center'});
        card?.querySelector('input[type="date"]')?.focus({preventScroll:true});
      });
      return;
    }
    const verb=action==='cancel'?'Cancel':action==='delete'?'Delete':'';
    if(verb&&!window.confirm(`${verb} the ${stage==='registration'?'member registration':stage==='candidate'?'candidate registration':'election preparation and voting'} schedule?`))return;
    setScheduleFeedback(current=>({...current,[stage]:null}));
    try {
      const suffix=`?electionId=${encodeURIComponent(electionId)}`;
      const data=await api(action==='cancel'?`/api/election-schedules/${stage}/cancel${suffix}`:`/api/election-schedules/${stage}${suffix}`,{method:action==='cancel'?'PATCH':'DELETE'});
      setSchedules(current=>({...current,[electionId]:{...current[electionId],[stage]:data}}));
      if(String(electionId)===String(selectedElectionId(stage)))setScheduleForms(current=>({...current,[stage]:data}));
      if(String(electionId)===String(selectedElectionId(stage)))setScheduleDirty(current=>({...current,[stage]:false}));
      setScheduleEditing(current=>({...current,[stage]:action==='reschedule'}));
      const feedbackKey=scheduleGroup(stage)==='preparationVoting'?'preparationVoting':stage;
      setScheduleFeedback(current=>({...current,[feedbackKey]:{message:action==='cancel'?'Schedule cancelled.':action==='delete'?'Schedule deleted.':'Edit the schedule above, then save the new dates and times.'}}));
      await load();
    } catch(error) {
      setScheduleFeedback(current=>({...current,[stage]:{error:error.message}}));
    }
  };
  const beginExtension=(stage,electionId=selectedElectionId(stage))=>{
    setExtensionStage(stage);
    setExtensionElectionId(String(electionId));
    setExtensionError('');
    const schedule=schedules[String(electionId)]?.[stage]||scheduleForms[stage]||{};
    setExtensionForm({closeDate:schedule.closeDate||'',closeTime:schedule.closeTime||''});
  };
  const saveExtension=async event=>{
    event.preventDefault();
    setExtensionSaving(true);
    setExtensionError('');
    try {
      const data=await api(`/api/elections/${extensionElectionId}/schedules/${extensionStage}/extend`,{method:'PATCH',body:JSON.stringify(extensionForm)});
      setSchedules(current=>({...current,[extensionElectionId]:{...current[extensionElectionId],[extensionStage]:data}}));
      if(String(extensionElectionId)===String(selectedElectionId(extensionStage)))setScheduleForms(current=>({...current,[extensionStage]:data}));
      if(String(extensionElectionId)===String(selectedElectionId(extensionStage)))setScheduleDirty(current=>({...current,[extensionStage]:false}));
      await load();
      setExtensionStage('');
    } catch(error) {
      setExtensionError(error.message);
    } finally {
      setExtensionSaving(false);
    }
  };
  const submit=async e=>{
    e.preventDefault();
    if(!editingElection&&form.testOnly&&!window.confirm('Create this as a test-only election? Development Mode may delete test elections and their voting activity, including after certification or publication.'))return;
    try {
      await api(editingElection?`/api/elections/${editingElection.id}`:'/api/elections',{method:editingElection?'PUT':'POST',body:JSON.stringify(editingElection?{name:form.name}:form)});
      setOpen(false);
      setEditingElection(null);
      setForm({name:'',testOnly:false});
      await load();
      await loadSchedules();
    } catch(error) {
      alert(error.message);
    }
  };
  const setTestFlag=async(election,testOnly)=>{
    const message=testOnly
      ?`Mark "${safeText(election.name)}" as a test election? If Development Mode is on, this election and its voting activity can be deleted regardless of status.`
      :`Remove the test-election mark from "${safeText(election.name)}"?`;
    if(!window.confirm(message))return;
    try {
      await api(`/api/elections/${election.id}`,{method:'PUT',body:JSON.stringify({testOnly})});
      await load();
    } catch(error) {
      alert(error.message);
    }
  };
  const editElection=election=>{
    setEditingElection(election);
    setForm({name:safeText(election.name),testOnly:false});
    setOpen(true);
  };
  const reviewResults=async(election,mode)=>{
    setReviewElection({...election,reviewMode:mode});
    setReviewData(null);
    setReviewError('');
    setReviewBusy(true);
    try {
      setReviewData(await api(`/api/elections/${election.id}/results`));
    } catch(error) {
      setReviewError(error.message);
    } finally {
      setReviewBusy(false);
    }
  };
  const verifyResults=async election=>{
    if(!window.confirm(`Verify the completed results for "${safeText(election.name)}"?`))return;
    try {
      await api(`/api/elections/${election.id}/certify`,{method:'POST'});
      await load();
    } catch(error) {
      alert(error.message);
    }
  };
  const publishResults=async election=>{
    if(!window.confirm(`Publish the verified results for "${safeText(election.name)}"?`))return;
    try {
      await api(`/api/elections/${election.id}/publish`,{method:'POST'});
      await load();
    } catch(error) {
      alert(error.message);
    }
  };
  const electionAction=async(election,action)=>{
    const prompts={
      unpublish:`Unpublish final results for "${safeText(election.name)}"?`,
      delete:election.testOnly&&developmentMode
        ?`Permanently delete test election "${safeText(election.name)}" and all voting activity attached to it?`
        :`Delete draft election "${safeText(election.name)}"?`,
    };
    if(prompts[action]&&!window.confirm(prompts[action]))return;
    try {
      const routes={
        unpublish:{path:`/api/elections/${election.id}/unpublish`,method:'POST'},
        delete:{path:`/api/elections/${election.id}`,method:'DELETE'},
      };
      await api(routes[action].path,{method:routes[action].method});
      await load();
    } catch(error) {
      alert(error.message);
    }
  };
  const hasSavedSchedule=stage=>{
    const current=scheduleForms[stage];
    const saved=schedules[selectedElectionId(stage)]?.[stage];
    const fields=['openDate','openTime','closeDate','closeTime'];
    return Boolean(
      hasValidScheduleRange(saved)&&saved.openTime&&saved.closeTime&&
      fields.every(field=>current?.[field]===saved[field]),
    );
  };
  const scheduleCard=(stage,title)=>{
    const current=scheduleForms[stage]||{};
    const feedback=scheduleFeedback[stage];
    const saved=hasSavedSchedule(stage);
    const locked=saved&&!scheduleEditing[stage];
    const group=scheduleGroup(stage);
    const electionId=selectedElectionId(stage);
    const expanded=scheduleExpanded[group]===true;
    const contentId=`schedule-form-${group}`;
    return <section className="panel schedule-card" key={stage} ref={element=>{scheduleCardRefs.current[stage]=element;}}>
      <header className="schedule-card-header"><div><h3>{title}</h3><p>Election activity · {safeText(current.timezone==='Africa/Kigali'?'Rwanda time (Africa/Kigali)':current.timezone||'Rwanda time (Africa/Kigali)')}</p></div><button type="button" className="schedule-expand-icon" aria-label={`${expanded?'Collapse':'Expand'} ${title}`} aria-expanded={expanded} aria-controls={contentId} onClick={()=>toggleScheduleForm(group)}>{expanded?<Minus aria-hidden="true"/>:<Plus aria-hidden="true"/>}</button></header>
      <div id={contentId} hidden={!expanded}>
        {feedback&&<div className={feedback.error?'alert error':'status-result'} role={feedback.error?'alert':'status'}>{feedback.error||feedback.message}</div>}
        <div className="form-grid schedule-grid"><label className="span-2">Select Election<select required value={electionId} onChange={event=>selectScheduleElection(group,event.target.value)}><option value="">Select an election</option>{rows.map(election=><option key={election.id} value={election.id}>{electionOptionLabel(election)}</option>)}</select></label><label>Opening date<input required type="date" value={current.openDate||''} disabled={locked} onChange={e=>changeSchedule(stage,'openDate',e.target.value)}/></label><label>Opening time<input required type="time" value={current.openTime||''} disabled={locked} onChange={e=>changeSchedule(stage,'openTime',e.target.value)}/></label><label>Closing date<input required type="date" value={current.closeDate||''} disabled={locked} onChange={e=>changeSchedule(stage,'closeDate',e.target.value)}/></label><label>Closing time<input required type="time" value={current.closeTime||''} disabled={locked} onChange={e=>changeSchedule(stage,'closeTime',e.target.value)}/></label><div className="form-actions"><button type="button" className="primary" onClick={()=>saveSchedule(stage)} disabled={!electionId||scheduleSaving[stage]||locked}>{scheduleSaving[stage]?'Saving...':scheduleEditing[stage]?'Update Schedule':saved?'Schedule Saved':'Save Schedule'}</button></div></div>
      </div>
    </section>;
  };
  const preparationVotingCard=()=>{
    const feedback=scheduleFeedback.preparationVoting;
    const electionId=selectedElectionId('preparation');
    const periodFields=stage=>{
      const current=scheduleForms[stage]||{};
      const saved=hasSavedSchedule(stage);
      const locked=saved&&!scheduleEditing[stage];
      const stageName=stage==='preparation'?'Preparation':'Voting';
      return <fieldset className="schedule-period" key={stage}><legend>{stageName} period</legend><div className="form-grid schedule-grid"><label>Opening date<input required type="date" value={current.openDate||''} disabled={locked} onChange={event=>changeSchedule(stage,'openDate',event.target.value)}/></label><label>Opening time<input required type="time" value={current.openTime||''} disabled={locked} onChange={event=>changeSchedule(stage,'openTime',event.target.value)}/></label><label>Closing date<input required type="date" value={current.closeDate||''} disabled={locked} onChange={event=>changeSchedule(stage,'closeDate',event.target.value)}/></label><label>Closing time<input required type="time" value={current.closeTime||''} disabled={locked} onChange={event=>changeSchedule(stage,'closeTime',event.target.value)}/></label></div></fieldset>;
    };
    const locked=hasSavedSchedule('preparation')&&!scheduleEditing.preparation&&hasSavedSchedule('voting')&&!scheduleEditing.voting;
    const expanded=scheduleExpanded.preparationVoting===true;
    const contentId='schedule-form-preparationVoting';
    return <section className="panel schedule-card" ref={element=>{scheduleCardRefs.current.preparationVoting=element;}}>
      <header className="schedule-card-header"><div><h3>Election Preparation and Voting Schedule Table</h3><p>Preparation and voting records linked to their election</p></div><button type="button" className="schedule-expand-icon" aria-label={`${expanded?'Collapse':'Expand'} election preparation and voting`} aria-expanded={expanded} aria-controls={contentId} onClick={()=>toggleScheduleForm('preparationVoting')}>{expanded?<Minus aria-hidden="true"/>:<Plus aria-hidden="true"/>}</button></header>
      <div id={contentId} hidden={!expanded}>
        {feedback&&<div className={feedback.error?'alert error':'status-result'} role={feedback.error?'alert':'status'}>{feedback.error||feedback.message}</div>}
        <div className="form-grid schedule-grid"><label className="span-2">Select Election<select required value={electionId} onChange={event=>selectScheduleElection('preparationVoting',event.target.value)}><option value="">Select an election</option>{rows.map(election=><option key={election.id} value={election.id}>{electionOptionLabel(election)}</option>)}</select></label></div>
        {periodFields('preparation')}
        {periodFields('voting')}
        <div className="form-actions"><button type="button" className="primary" onClick={savePreparationVoting} disabled={!electionId||scheduleSaving.preparationVoting||locked}>{scheduleSaving.preparationVoting?'Saving...':locked?'Schedule Saved':'Save Preparation and Voting'}</button></div>
      </div>
    </section>;
  };
  const scheduleActions=(stage,electionId,current)=>{
    if(!current?.openDate||!current?.closeDate)return '—';
    return <div className="row-actions schedule-actions"><button className="primary" onClick={()=>beginExtension(stage,electionId)}>Extend Time</button>{current.status!=='Cancelled'&&<button className="schedule-cancel-button" onClick={()=>scheduleAction(stage,'cancel',electionId)}>Cancel</button>}<button onClick={()=>scheduleAction(stage,'reschedule',electionId)}>Reschedule</button></div>;
  };
  const scheduleRecord=stage=>{
    const records=rows.flatMap(election=>{
      const current=schedules[String(election.id)]?.[stage];
      if(!current?.openDate||!current?.closeDate)return [];
      return [{
        electionName:safeText(election.name),
        electionId:displayElectionNumber(election.id),
        status:<span className={`badge ${statusClass(current.status)}`}>{safeText(current.status||'Scheduled')}</span>,
        opening:`${safeText(current.openDate)} ${safeText(current.openTime||'00:00')}`,
        closing:`${safeText(current.closeDate)} ${safeText(current.closeTime||'23:59')}`,
        timezone:safeText(current.timezone==='Africa/Kigali'||!current.timezone?'Rwanda time (Africa/Kigali)':current.timezone),
        actions:scheduleActions(stage,election.id,current),
      }];
    });
    return <section className="panel schedule-record" key={`${stage}-record`}><DataTable columns={[
      {key:'electionName',label:'Election Name'},
      {key:'electionId',label:'Election No.'},
      {key:'status',label:'Status'},
      {key:'opening',label:'Opening'},
      {key:'closing',label:'Closing'},
      {key:'timezone',label:'Time Zone'},
      {key:'actions',label:'Actions'},
    ]} rows={records} empty="No schedules available."/></section>;
  };
  const preparationVotingRecord=()=>{
    const records=rows.flatMap(election=>{
      const schedulesForElection=schedules[String(election.id)]||{};
      const preparation=schedulesForElection.preparation;
      const voting=schedulesForElection.voting;
      if(!preparation?.openDate&&!voting?.openDate)return [];
      return [{
        electionName:safeText(election.name),
        electionId:displayElectionNumber(election.id),
        preparationOpening:preparation?.openDate?`${preparation.openDate} ${preparation.openTime||''}`:'—',
        preparationClosing:preparation?.closeDate?`${preparation.closeDate} ${preparation.closeTime||''}`:'—',
        votingOpening:voting?.openDate?`${voting.openDate} ${voting.openTime||''}`:'—',
        votingClosing:voting?.closeDate?`${voting.closeDate} ${voting.closeTime||''}`:'—',
        status:<div>Preparation: {safeText(preparation?.status||'Not scheduled')}<br/>Voting: {safeText(voting?.status||'Not scheduled')}</div>,
        actions:<div className="schedule-action-pair">{scheduleActions('preparation',election.id,preparation)}{scheduleActions('voting',election.id,voting)}</div>,
      }];
    });
    return <section className="panel schedule-record"><DataTable columns={['electionName',{key:'electionId',label:'Election No.'},'preparationOpening','preparationClosing','votingOpening','votingClosing','status','actions']} rows={records} empty="No schedules available."/></section>;
  };
  const completedRows=rows.filter(election=>['Completed','Published','Certified','Under Verification','Closed'].includes(election.status)||election.certified||election.published);
  return <>
    <PageHeader title="Election Management" subtitle="Create official elections and manage their independent schedules" action={<button className="primary" onClick={()=>{setEditingElection(null);setForm({name:'',testOnly:false});setOpen(true);}}><Plus/> Create Election</button>}/>
    {scheduleLoadError&&<div className="alert error">{scheduleLoadError}</div>}
    <section className="panel election-record-panel election-list-panel">
      <DataTable columns={[{key:'electionNumber',label:'No.'},'name','status','electionDate','actions']} rows={rows.map((election,index)=>({
        ...election,
        electionNumber:index+1,
        name:<>{safeText(election.name)}{election.testOnly&&<span className="election-test-badge">Test</span>}</>,
        status:<span className={`status ${statusClass(election.status)}`}>{safeText(election.status)}</span>,
        electionDate:safeText(election.electionDate||'Not scheduled'),
        actions:<div className="row-actions election-record-actions"><button onClick={()=>editElection(election)}>Edit</button><button onClick={()=>setTestFlag(election,!election.testOnly)}>{election.testOnly?'Remove test mark':'Mark as test'}</button><button className="reject-button" onClick={()=>electionAction(election,'delete')}>Delete</button></div>,
      }))} empty="No elections available."/></section>
    {scheduleCard('registration','B. Member Registration Scheduling Form')}
    {scheduleRecord('registration')}
    {scheduleCard('candidate','C. Candidate Registration Scheduling Form')}
    {scheduleRecord('candidate')}
    {preparationVotingCard()}
    {preparationVotingRecord()}
    <section className="panel election-record-panel"><PageHeader title="E. Election Record Publish Table" subtitle="Completed elections, verified vote totals, and publication details"/>
      <DataTable columns={['name',{key:'electionId',label:'Election No.'},'electionDate','status','totalRegisteredVoters','totalVotesCast','publishedAt','publishedBy','actions']} rows={completedRows.map(election=>({
        name:safeText(election.name),
        electionId:displayElectionNumber(election.id),
        electionDate:safeText(election.electionDate||election.startDate||'—'),
        status:<span className={`status ${statusClass(election.status)}`}>{safeText(election.status)}</span>,
        totalRegisteredVoters:election.totalRegisteredVoters??0,
        totalVotesCast:election.totalVotesCast??0,
        publishedAt:safeText(election.publishedAt||'—'),
        publishedBy:safeText(election.publishedBy||'—'),
        actions:<div className="row-actions election-record-actions"><button onClick={()=>reviewResults(election,'view')}>View Results</button><button onClick={()=>reviewResults(election,'review')}>Review Candidate Vote Totals</button>{!election.certified&&<button className="secondary" onClick={()=>verifyResults(election)}>Verify Results</button>}{election.certified&&!election.published&&<button className="primary" onClick={()=>publishResults(election)}>Publish Results</button>}{election.published&&<button className="schedule-cancel-button" onClick={()=>electionAction(election,'unpublish')}>Unpublish</button>}</div>,
      }))} empty="No completed elections available."/></section>
    {extensionStage&&<Modal title="Extend Schedule Time" onClose={()=>setExtensionStage('')}><form className="form-grid" onSubmit={saveExtension}>{extensionError&&<div className="alert error span-2">{extensionError}</div>}<p className="span-2">Set a later closing date and time. The opening time stays unchanged.</p><label>New closing date<input type="date" required value={extensionForm.closeDate} onChange={event=>setExtensionForm({...extensionForm,closeDate:event.target.value})}/></label><label>New closing time<input type="time" required value={extensionForm.closeTime} onChange={event=>setExtensionForm({...extensionForm,closeTime:event.target.value})}/></label><div className="form-actions"><button type="button" className="secondary" onClick={()=>setExtensionStage('')}>Cancel</button><button className="primary" disabled={extensionSaving}>{extensionSaving?'Saving...':'Extend Time'}</button></div></form></Modal>}
    {open&&<Modal title={editingElection?'Edit Election':'Create Election'} onClose={()=>{setOpen(false);setEditingElection(null);}}><form className="form-grid" onSubmit={submit}><label className="span-2">Election name<input value={form.name} onChange={event=>setForm({...form,name:event.target.value})} required/></label>{!editingElection&&<label className="span-2 declaration"><input type="checkbox" checked={form.testOnly} onChange={event=>setForm({...form,testOnly:event.target.checked})}/> Mark as a test election (Development Mode can remove it and its voting data)</label>}<div className="form-actions"><button type="button" className="secondary" onClick={()=>{setOpen(false);setEditingElection(null);}}>Cancel</button><button className="primary">{editingElection?'Save Changes':'Create Election'}</button></div></form></Modal>}
    {reviewElection&&<Modal title={reviewElection.reviewMode==='review'?'Candidate Vote Totals':`Results · ${safeText(reviewElection.name)}`} onClose={()=>{setReviewElection(null);setReviewData(null);}}>{reviewBusy?<p>Loading results...</p>:reviewError?<div className="alert error">{reviewError}</div>:reviewData&&<><div className="summary-strip"><div><span>Eligible voters</span><b>{reviewData.eligibleVoters}</b></div><div><span>Votes cast</span><b>{reviewData.ballotsSubmitted}</b></div><div><span>Turnout</span><b>{reviewData.turnout}%</b></div></div>{reviewData.positions.map(position=><section className="panel" key={position.id}><h3>{safeText(position.name)}</h3><DataTable columns={['candidate','party','votes','percentage']} rows={position.candidates.map(candidate=>({candidate:safeText(candidate.name),party:safeText(candidate.partyName||'—'),votes:candidate.votes,percentage:`${candidate.percentage}%`}))} empty="No candidate vote totals available."/></section>)}</>}</Modal>}
  </>;
}

function Ballot() {
  const [elections,setElections]=useState([]);
  useEffect(()=>{api('/api/elections').then(data=>setElections(Array.isArray(data)?data:[])).catch(()=>setElections([]));},[]);
  const active=elections.find(election=>election.status==='Open');
  return <><PageHeader title="Election & Voting" subtitle="Manage the public voting process"/><section className="panel">
    {active?<><h2>{safeText(active.name)}</h2><p>Voting is open. Members verify their registered email, Membership ID, and date of birth on the public page before casting a ballot.</p><a className="primary" href="/public/vote">Open Public Voting Page</a></>:<div className="empty-state"><Vote/><h3>No election is currently open</h3><p>Members will be able to cast their votes when the administrator opens an election.</p></div>}
  </section></>;
}

function Results({ final=false }) {
  const [data,setData]=useState(null),[refresh,setRefresh]=useState(0);
  const [reportError,setReportError]=useState('');
  const [reportBusy,setReportBusy]=useState(false);
  useEffect(()=>{api('/api/elections').then(es=>{
    if(!Array.isArray(es)) return;
    const e=es.find(x=>x?.status==='Open'||x?.status==='Closed')||es[0];
    if(e?.id) api(`${final?'/api/results/final':'/api/results/live'}/${e.id}`).then(value=>setData(value&&typeof value==='object'?value:null)).catch(()=>setData(null));
  }).catch(()=>setData(null))},[final,refresh]);
  useEffect(()=>{if(final)return;const socket=io(SOCKET_API||window.location.origin);socket.on('results-update',()=>setRefresh(x=>x+1));return()=>socket.disconnect()},[final]);
  const exportFinalResults=async format=>{
    const printWindow=format==='pdf'?window.open('about:blank','_blank'):null;
    if(format==='pdf'&&!printWindow){setReportError('Allow pop-ups to open the printable final report.');return;}
    setReportBusy(true);
    setReportError('');
    try {
      const token=localStorage.getItem('lofa-token')||sessionStorage.getItem('lofa-token');
      const response=await fetch(`${API}/api/reports/final-election-results/export?format=${format}`,{
        headers:token?{Authorization:`Bearer ${token}`}:{},
        credentials:'include',
      });
      if(!response.ok){
        let message='Could not generate the final-results report.';
        try{const result=await response.json();if(result.error)message=result.error;}catch{}
        throw new Error(message);
      }
      if(format==='csv'){
        const objectUrl=URL.createObjectURL(await response.blob());
        const link=document.createElement('a');
        link.href=objectUrl;
        link.download='final-election-results-report.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(()=>URL.revokeObjectURL(objectUrl),60000);
      } else {
        printWindow.document.open();
        printWindow.document.write(await response.text());
        printWindow.document.close();
        window.setTimeout(()=>{printWindow.focus();printWindow.print();},300);
      }
    } catch(error) {
      if(printWindow&&!printWindow.closed)printWindow.close();
      setReportError(error.message);
    } finally {
      setReportBusy(false);
    }
  };
  if(!data) return <><PageHeader title={final?'Final Results':'Live Results'} subtitle={final?'Certified election results':'Current election tally'} /><section className="panel empty-state"><Trophy/><h3>{final?'Final results are awaiting publication':'Results unavailable'}</h3></section></>;
  const positions=Array.isArray(data.positions)?data.positions:[];
  return <><PageHeader title={final?'Final Results':'Live Results'} subtitle={safeText(data?.election?.name)} action={final&&<div className="report-actions"><button className="secondary" onClick={()=>window.print()}><Printer/> Print</button><button className="primary" disabled={reportBusy} onClick={()=>exportFinalResults('pdf')}><Download/> PDF / Save</button><button className="secondary" disabled={reportBusy} onClick={()=>exportFinalResults('csv')}>Excel/CSV</button></div>}/>{reportError&&<div className="alert error" role="alert">{reportError}</div>}<div className="summary-strip"><div><span>Total eligible voters</span><b>{safeText(data.eligibleVoters)}</b></div><div><span>Ballots submitted</span><b>{safeText(data.ballotsSubmitted)}</b></div><div><span>Voter turnout</span><b>{safeText(data.turnout)}%</b></div></div>
    {positions.map((p,pi)=>{const candidates=Array.isArray(p?.candidates)?p.candidates:[];const sorted=[...candidates].sort((a,b)=>(Number(b?.votes)||0)-(Number(a?.votes)||0));return <section className="panel result-position" key={p?.id||pi}><div className="result-position-head"><h3>{safeText(p?.name)}</h3><span>{safeText(p?.totalVotes)} valid votes</span></div>{sorted.map((c,i)=><div className="result-row" key={c?.id||i}><div className="rank">{i+1}</div><div className="candidate-avatar small">{safeText(c?.name).split(' ').filter(Boolean).map(x=>x[0]).join('').slice(0,2)||'C'}</div><div className="result-info"><div><b>{safeText(c?.name)}</b>{i===0&&!p?.tied&&<span className="winner">WINNER</span>}{p?.tied&&i===0&&<span className="winner tied">TIED</span>}<strong>{safeText(c?.votes)} votes · {safeText(c?.percentage)}%</strong></div><div className="result-track"><div className={i===0?'winner-bar':i===1?'blue-bar':'orange-bar'} style={{width:`${Number(c?.percentage)||0}%`}}/></div></div></div>)}<div className="margin">{p?.tied?'Tied — committee tie-resolution required':`Winning margin: ${safeText(p?.margin)} vote${Number(p?.margin)===1?'':'s'}`}</div></section>})}</>;
}

function GenericPage({ name }) {
  const [rows,setRows]=useState([]);
  const [settings,setSettings]=useState({developmentMode:false});
  const [settingsError,setSettingsError]=useState('');
  const [settingsLoading,setSettingsLoading]=useState(true);
  const [settingsSaving,setSettingsSaving]=useState(false);
  const [loginOtpSettings,setLoginOtpSettings]=useState({enabled:false,relayConfigured:false});
  const [loginOtpLoading,setLoginOtpLoading]=useState(true);
  const [loginOtpSaving,setLoginOtpSaving]=useState(false);
  const [loginOtpError,setLoginOtpError]=useState('');
  const [loginOtpSuccess,setLoginOtpSuccess]=useState('');
  const [account,setAccount]=useState({email:''});
  const [accountPassword,setAccountPassword]=useState('');
  const [accountPasswordVisible,setAccountPasswordVisible]=useState(false);
  const [accountLoading,setAccountLoading]=useState(true);
  const [accountSaving,setAccountSaving]=useState(false);
  const [accountError,setAccountError]=useState('');
  const [accountSuccess,setAccountSuccess]=useState('');
  const [gmailSettings,setGmailSettings]=useState({configured:false,email:'',relayUrl:''});
  const [gmailRelayUrl,setGmailRelayUrl]=useState('');
  const [gmailRelaySecret,setGmailRelaySecret]=useState('');
  const [gmailLoading,setGmailLoading]=useState(true);
  const [gmailSaving,setGmailSaving]=useState(false);
  const [gmailError,setGmailError]=useState('');
  const [gmailSuccess,setGmailSuccess]=useState('');
  const [reportError,setReportError]=useState('');
  const [reportBusy,setReportBusy]=useState(false);
  useEffect(()=>{
    if(name==='Reports') return;
    if(name==='Settings') {
      let active=true;
      api('/api/settings')
        .then(value=>{if(active){setSettings({...value,developmentMode:value.developmentMode===true});setSettingsError('');}})
        .catch(error=>{if(active)setSettingsError(error.message);})
        .finally(()=>{if(active)setSettingsLoading(false);});
      api('/api/settings/account')
        .then(value=>{if(active)setAccount({email:value.user.email||''});})
        .catch(error=>{if(active)setAccountError(error.message);})
        .finally(()=>{if(active)setAccountLoading(false);});
      api('/api/settings/login-otp')
        .then(value=>{if(active)setLoginOtpSettings({enabled:value.enabled===true,relayConfigured:value.relayConfigured===true});})
        .catch(error=>{if(active)setLoginOtpError(error.message);})
        .finally(()=>{if(active)setLoginOtpLoading(false);});
      api('/api/settings/gmail')
        .then(value=>{if(active){setGmailSettings({configured:value.configured===true,email:value.email||'',relayUrl:value.relayUrl||''});setGmailRelayUrl(value.relayUrl||'');}})
        .catch(error=>{if(active)setGmailError(error.message);})
        .finally(()=>{if(active)setGmailLoading(false);});
      return()=>{active=false;};
    }
    api(name==='Audit Logs'?'/api/audit':`/api/reports/${statusClass(name).replaceAll('-','-')}`).then(d=>setRows(Array.isArray(d)?d:(d&&Array.isArray(d.audit)?d.audit:[]))).catch(()=>setRows([]));
  },[name]);
  const titles={Reports:['Election Reports','Generate official PDF, Excel and printed reports'], 'Audit Logs':['Audit Logs','Tamper-evident administrative activity'],Settings:['Settings','Election system configuration']};
  const reportTypes=[
    ['member-registration','Member registration'],
    ['approved-candidates','Approved candidates'],
    ['election-participation','Election participation'],
    ['live-election','Live election'],
    ['final-election-results','Final election results'],
    ['candidate-performance','Candidate performance'],
    ['position-by-position-results','Position-by-position results'],
    ['voter-turnout','Voter turnout'],
    ['election-audit','Election audit'],
  ];
  const toggleDevelopmentMode=async()=>{
    const developmentMode=!settings.developmentMode;
    const confirmation=developmentMode
      ?'Enable Development Mode? Only elections explicitly marked as test elections will be eligible for deletion regardless of status.'
      :'Disable Development Mode? Published and certified election deletion protections will be restored.';
    if(!window.confirm(confirmation))return;
    setSettingsSaving(true);
    setSettingsError('');
    try {
      const updated=await api('/api/settings',{method:'PUT',body:JSON.stringify({developmentMode})});
      setSettings(updated);
    } catch(error) {
      setSettingsError(error.message);
    } finally {
      setSettingsSaving(false);
    }
  };
  const toggleLoginOtp=async()=>{
    const enabled=!loginOtpSettings.enabled;
    if(enabled&&!loginOtpSettings.relayConfigured){
      setLoginOtpError('Connect and verify the Gmail relay before enabling email OTP.');
      return;
    }
    if(!window.confirm(`${enabled?'Enable':'Disable'} email verification codes for administrator sign-in?`))return;
    setLoginOtpSaving(true);
    setLoginOtpError('');
    setLoginOtpSuccess('');
    try {
      const updated=await api('/api/settings/login-otp',{method:'PUT',body:JSON.stringify({enabled})});
      setLoginOtpSettings(updated);
      setLoginOtpSuccess(`Email OTP ${updated.enabled?'enabled':'disabled'} for administrator sign-in.`);
    } catch(error) {
      setLoginOtpError(error.message);
    } finally {
      setLoginOtpSaving(false);
    }
  };
  const saveAccountEmail=async event=>{
    event.preventDefault();
    setAccountSaving(true);
    setAccountError('');
    setAccountSuccess('');
    try {
      const updated=await api('/api/settings/account',{
        method:'PUT',
        body:JSON.stringify({email:account.email,currentPassword:accountPassword}),
      },{retryNetworkErrors:false});
      for(const storage of [localStorage,sessionStorage]){
        storage.setItem('lofa-token',updated.token);
        storage.setItem('lofa-user',JSON.stringify(updated.user));
      }
      setAccount({email:updated.user.email});
      setAccountPassword('');
      setAccountSuccess('Login email updated. Use the new email for future sign-ins and password reset requests.');
    } catch(error) {
      setAccountError(error.message);
    } finally {
      setAccountSaving(false);
    }
  };
  const saveGmailRelay=async event=>{
    event.preventDefault();
    setGmailSaving(true);
    setGmailError('');
    setGmailSuccess('');
    try {
      const updated=await api('/api/settings/gmail',{
        method:'PUT',
        body:JSON.stringify({relayUrl:gmailRelayUrl,sharedSecret:gmailRelaySecret}),
      },{retryNetworkErrors:false});
      setGmailSettings(updated);
      setGmailRelayUrl(updated.relayUrl);
      setGmailRelaySecret('');
      setGmailSuccess(`Gmail relay verified and connected: ${updated.email}`);
    } catch(error) {
      setGmailError(error.message);
    } finally {
      setGmailSaving(false);
    }
  };
  const generateReport=async(type,format)=>{
    const printWindow=format==='pdf'||format==='print'?window.open('about:blank','_blank'):null;
    if((format==='pdf'||format==='print')&&!printWindow){
      setReportError('Allow pop-ups to open the printable report.');
      return;
    }
    setReportBusy(true);
    setReportError('');
    try {
      const token=localStorage.getItem('lofa-token')||sessionStorage.getItem('lofa-token');
      const response=await fetch(`${API}/api/reports/${encodeURIComponent(type)}/export?format=${format}`,{
        headers:token?{Authorization:`Bearer ${token}`}:{},
        credentials:'include',
      });
      if(!response.ok){
        let message='Could not generate the report.';
        try{const data=await response.json();if(data.error)message=data.error;}catch{}
        throw new Error(message);
      }
      if(format==='csv'){
        const blob=await response.blob();
        const objectUrl=URL.createObjectURL(blob);
        const link=document.createElement('a');
        link.href=objectUrl;
        link.download=`${type}-report.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(()=>URL.revokeObjectURL(objectUrl),60000);
      } else {
        const html=await response.text();
        printWindow.document.open();
        printWindow.document.write(html);
        printWindow.document.close();
        window.setTimeout(()=>{printWindow.focus();printWindow.print();},300);
      }
    } catch(error) {
      if(printWindow&&!printWindow.closed)printWindow.close();
      setReportError(error.message);
    } finally {
      setReportBusy(false);
    }
  };
  const settingsContent=<>
    {settingsError&&<div className="alert error settings-error" role="alert">{settingsError}</div>}
    <div className="settings-grid"><label>Association name<input value="LOFA STUDENTS ASSOCIATION" readOnly/></label><label>Live results visibility<select><option>Committee and public</option><option>Committee only</option></select></label><label>Default position selection<select><option>One candidate per position</option><option>Multiple candidates per position</option></select></label><button className="primary">Save Settings</button></div>
    <section className="development-mode-card"><div className="development-mode-controls"><h3>Development Mode</h3><span className="development-mode-label">{settings.developmentMode?'Enabled':'Disabled'}</span><button className={`development-mode-toggle ${settings.developmentMode?'enabled':''}`} type="button" role="switch" aria-checked={settings.developmentMode} disabled={settingsLoading||settingsSaving} onClick={toggleDevelopmentMode}>{settingsLoading?'Loading...':settingsSaving?'Saving...':settings.developmentMode?'ON':'OFF'}</button></div><p>Allows the administrator to delete test elections regardless of their status during system development and testing.</p><small>Only elections explicitly marked as test elections can bypass published or certified election protections.</small></section>
    <section className="settings-email-card">
      <div className="settings-email-heading"><div><h3>Administrator Account</h3><p>Change the email used to sign in and receive password reset links.</p></div></div>
      {accountError&&<div className="alert error" role="alert">{accountError}</div>}
      {accountSuccess&&<div className="status-result" role="status">{accountSuccess}</div>}
      <form className="settings-grid settings-email-form" onSubmit={saveAccountEmail}>
        <label>Administrator login email<input type="email" autoComplete="email" value={account.email} onChange={event=>setAccount({email:event.target.value})} required disabled={accountLoading||accountSaving}/></label>
        <label>Current password<div className="login-password-field"><input type={accountPasswordVisible?'text':'password'} autoComplete="current-password" value={accountPassword} onChange={event=>setAccountPassword(event.target.value)} required disabled={accountLoading||accountSaving}/><button type="button" className="login-password-toggle" aria-label={accountPasswordVisible?'Hide password':'Show password'} aria-pressed={accountPasswordVisible} onClick={()=>setAccountPasswordVisible(visible=>!visible)}>{accountPasswordVisible?<EyeOff/>:<Eye/>}</button></div></label>
        <button className="primary" type="submit" disabled={accountLoading||accountSaving}>{accountLoading?'Loading account...':accountSaving?'Saving...':'Save Account Email'}</button>
      </form>
    </section>
    <section className="settings-email-card">
      <div className="settings-email-heading"><div><h3>Password Reset & Sign-in Email</h3><p>Connect Gmail through a secure Google Apps Script relay over HTTPS.</p></div><span className={`settings-email-status ${gmailSettings.configured?'configured':''}`}>{gmailLoading?'Checking...':gmailSettings.configured?`Connected: ${gmailSettings.email}`:'Not connected'}</span></div>
      {gmailError&&<div className="alert error" role="alert">{gmailError}</div>}
      {gmailSuccess&&<div className="status-result" role="status">{gmailSuccess}</div>}
      <p className="settings-email-help">Deploy the provided Google Apps Script as a Web App (execute as you; access: anyone). In its Script Properties, set GMAIL_RELAY_SECRET to a random 32+ character secret and GMAIL_SENDER_EMAIL to your Gmail address.</p>
      <form className="settings-grid settings-email-form" onSubmit={saveGmailRelay}>
        <label>Apps Script Web App URL<input type="url" value={gmailRelayUrl} onChange={event=>setGmailRelayUrl(event.target.value)} placeholder="https://script.google.com/macros/s/.../exec" required/></label>
        <label>Shared relay secret<input type="password" autoComplete="new-password" minLength={32} maxLength={128} value={gmailRelaySecret} onChange={event=>setGmailRelaySecret(event.target.value)} placeholder={gmailSettings.configured?'Enter the current/new shared secret':'Paste the Script Properties secret'} required/></label>
        <button className="primary" type="submit" disabled={gmailLoading||gmailSaving}>{gmailSaving?'Verifying and saving...':'Verify & Save Gmail Relay'}</button>
      </form>
      <p className="settings-email-help">The app sends password resets and sign-in codes to the relay over HTTPS. The shared secret is encrypted before storage and never returned. Copy the updated script from <code>backend/google-apps-script.js</code> and redeploy it before enabling OTP support.</p>
    </section>
    <section className="settings-email-card">
      <div className="settings-email-heading"><div><h3>Administrator Sign-in OTP</h3><p>Require an 8-digit email code after the administrator password.</p></div><span className={`settings-email-status ${loginOtpSettings.enabled?'configured':''}`}>{loginOtpLoading?'Checking...':loginOtpSettings.enabled?'Enabled':'Disabled'}</span></div>
      {loginOtpError&&<div className="alert error" role="alert">{loginOtpError}</div>}
      {loginOtpSuccess&&<div className="status-result" role="status">{loginOtpSuccess}</div>}
      <p className="settings-email-help">{loginOtpSettings.relayConfigured?'Codes are sent to the administrator login email and expire after 5 minutes.':'Connect and verify the Gmail relay above before enabling OTP.'}</p>
      <button className={`development-mode-toggle ${loginOtpSettings.enabled?'enabled':''}`} type="button" role="switch" aria-checked={loginOtpSettings.enabled} disabled={loginOtpLoading||loginOtpSaving||(!loginOtpSettings.relayConfigured&&!loginOtpSettings.enabled)} onClick={toggleLoginOtp}>{loginOtpLoading?'Loading...':loginOtpSaving?'Saving...':loginOtpSettings.enabled?'ON':'OFF'}</button>
    </section>
  </>;
  return <><PageHeader title={titles[name]?.[0]||name} subtitle={titles[name]?.[1]}/><section className="panel">
    {name==='Reports'?<>{reportError&&<div className="alert error" role="alert">{reportError}</div>}<div className="report-grid">{reportTypes.map(([type,title])=><article className="report-card" key={type}><div className="report-card-title"><FileText/><b>{title}</b></div><div className="report-card-actions"><button disabled={reportBusy} onClick={()=>generateReport(type,'pdf')}>PDF</button><button disabled={reportBusy} onClick={()=>generateReport(type,'csv')}>Excel</button><button disabled={reportBusy} onClick={()=>generateReport(type,'print')}>Print</button></div></article>)}</div></>:name==='Settings'?settingsContent:<DataTable columns={['time','actor','action','type']} rows={rows}/>}
  </section></>;
}

class PageErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return <section className="panel empty-state"><h3>This page could not be loaded</h3><p>Use the sidebar to open another module.</p></section>;
    }
    return this.props.children;
  }
}

function PublicBrand() {
  const path=window.location.pathname;
  const [menuOpen,setMenuOpen]=useState(false);
  const groups=[
    ['Explore',[
      ['/public/about','About the Election'],
      ['/public/candidates','View Candidates'],
      ['/public/timetable','Election Timetable'],
      ['/public/final-results','Final Results'],
      ['/public/contact','Contact'],
    ]],
    ['Participate',[
      ['/public/register','Register as a Member'],
      ['/public/candidate-registration','Candidate Registration'],
      ['/public/vote','Cast Your Vote'],
    ]],
    ['Application Status',[
      ['/public/status','Check Registration Status'],
      ['/public/candidate-status','Track Candidate Application'],
    ]],
  ];
  const isActive=(href)=>href==='/'?path==='/' || path==='':path.startsWith(href);
  return <header className="public-nav">
    <a className="public-brand" href="/"><div className="crest flag-crest"><img src="/lofa-flag.png" alt="Lofa Students Association flag"/></div><div><strong>LOFA STUDENTS ASSOCIATION</strong><span>ONLINE ELECTION MANAGEMENT SYSTEM</span></div></a>
    <button className="public-menu-button" type="button" aria-label={menuOpen?'Close navigation menu':'Open navigation menu'} aria-expanded={menuOpen} onClick={()=>setMenuOpen(open=>!open)}>{menuOpen?<X/>:<Menu/>}</button>
    <nav aria-label="Public navigation" className={menuOpen?'public-nav-open':''}>
      <a href="/" className={isActive('/')?'active':''} onClick={()=>setMenuOpen(false)}>Home</a>
      {groups.map(([label,links])=><details className="public-nav-group" key={label}>
        <summary className={links.some(([href])=>isActive(href))?'active':''}>{label}</summary>
        <div className="public-nav-dropdown">
          {links.map(([href,linkLabel])=><a key={href} href={href} className={isActive(href)?'active':''} onClick={()=>setMenuOpen(false)}>{linkLabel}</a>)}
        </div>
      </details>)}
      <a href="/login" className={`public-login ${path.startsWith('/login')?'active':''}`} onClick={()=>setMenuOpen(false)}>Admin Login</a>
    </nav>
  </header>;
}

function PublicFooter() {
  return <footer className="public-footer"><div><strong>LOFA STUDENTS ASSOCIATION</strong><p>Free, transparent and credible elections.</p></div><div><b>Election Committee</b><p>lofaelection@example.com</p></div></footer>;
}

function PublicCandidates() {
  const [groups,setGroups]=useState([]),[elections,setElections]=useState([]),[electionId,setElectionId]=useState('');
  useEffect(()=>{api('/api/public/elections').then(data=>{if(Array.isArray(data)){setElections(data);if(data.length)setElectionId(String(data[0].id));}}).catch(()=>setElections([]));},[]);
  useEffect(()=>{if(electionId)api(`/api/public/candidates?electionId=${encodeURIComponent(electionId)}`).then(data=>setGroups(Array.isArray(data)?data:[])).catch(()=>setGroups([]));},[electionId]);
  return <><PublicBrand/><main className="public-page"><PageHeader title="Approved Candidates" subtitle="Candidates approved for the selected election"/><section className="panel"><label>Select election<select value={electionId} onChange={event=>setElectionId(event.target.value)}>{elections.map(election=><option key={election.id} value={election.id}>{safeText(election.name)}</option>)}</select></label></section>{groups.map(group=><section className="public-position" key={group.id}><h2>{safeText(group.name)}</h2><div className="public-candidate-grid">{group.candidates.map(candidate=><article className="public-candidate" key={candidate.id}>{candidate.candidatePhotoUrl?<img className="public-candidate-photo" src={`${API}${candidate.candidatePhotoUrl}`} alt={`${safeText(candidate.name)} candidate photo`}/>:<div className="candidate-avatar">{safeText(candidate.name).split(' ').map(x=>x[0]).join('').slice(0,2)||'C'}</div>}<h3>{safeText(candidate.name)}</h3>{(candidate.partyName||candidate.partyLogoUrl)&&<div className="candidate-party">{candidate.partyLogoUrl&&<img src={`${API}${candidate.partyLogoUrl}`} alt={`${safeText(candidate.partyName)} party logo`}/>}<span>{safeText(candidate.partyName)}</span></div>}<p>{safeText(candidate.biography)||'Candidate information will be updated by the election committee.'}</p><b>{safeText(candidate.manifesto)}</b></article>)}</div></section>)}</main><PublicFooter/></>;
}

function PublicTimetable() {
  const [data,setData]=useState(null);
  useEffect(()=>{
    let active=true;
    const refresh=()=>api('/api/public/timetable').then(result=>{if(active)setData(result)}).catch(()=>{if(active)setData(null)});
    refresh();
    const timer=setInterval(refresh,30000);
    return ()=>{active=false;clearInterval(timer)};
  },[]);
  const stages=[['registration','Member Registration'],['candidate','Candidate Registration'],['preparation','Election Preparation'],['voting','Voting']];
  const rows=(Array.isArray(data?.elections)?data.elections:[]).flatMap(election=>stages.flatMap(([key,label])=>{
    const schedule=election.schedules?.[key]||{};
    if(!schedule.openDate||!schedule.closeDate)return [];
    return [{stage:`${safeText(election.name)} · ${label}`,status:safeText(schedule.status||'Scheduled'),opening:`${safeText(schedule.openDate)} ${safeText(schedule.openTime)}`,closing:`${safeText(schedule.closeDate)} ${safeText(schedule.closeTime)}`,timezone:safeText(schedule.timezone==='Africa/Kigali'?'Rwanda time (Africa/Kigali)':schedule.timezone)}];
  }));
  return <><PublicBrand/><main className="public-page"><PageHeader title="Election Timetable" subtitle="Official election dates and stages"/><section className="panel"><DataTable columns={['stage','status','opening','closing','timezone']} rows={rows}/></section></main><PublicFooter/></>;
}

function PublicRegistration() {
  const [form,setForm]=useState({name:'',gender:'',dateOfBirth:'',phone:'',email:'',county:'',district:'',institution:'',course:'',year:''});
  const [passport,setPassport]=useState(null);
  const [result,setResult]=useState(null);
  const [registrationElections,setRegistrationElections]=useState([]);
  const [registrationElectionId,setRegistrationElectionId]=useState('');
  useEffect(()=>{
    let active=true;
    const refresh=()=>api('/api/public/timetable').then(data=>{if(active){const open=(data.elections||[]).filter(election=>election.schedules?.registration?.status==='Open');setRegistrationElections(open);setRegistrationElectionId(current=>open.some(election=>String(election.id)===current)?current:(open[0]?String(open[0].id):''));}}).catch(()=>{if(active)setRegistrationElections([])});
    refresh();
    const timer=setInterval(refresh,30000);
    return ()=>{active=false;clearInterval(timer)};
  },[]);
  const submit=async e=>{
    e.preventDefault();
    const body=new FormData();
    Object.entries(form).forEach(([key,value])=>body.append(key,value));
    if(passport) body.append('passport',passport);
    try{setResult(await api(`/api/public/member-applications?electionId=${encodeURIComponent(registrationElectionId)}`,{method:'POST',body,headers:{}}));}catch(error){setResult({error:error.message});}
  };
  if(result&&!result.error) return <><PublicBrand/><main className="public-page"><section className="panel success-state"><CheckCircle2/><h2>Application Submitted</h2><p>Application reference</p><b>{result.reference}</b><p>Status: {result.status}</p><a className="primary" href="/public/status">Check Status</a></section></main><PublicFooter/></>;
  return <><PublicBrand/><main className="public-page"><PageHeader title="Register as a Member" subtitle="Submit a membership application"/><section className="panel">
    {!registrationElections.length?<div className="empty-state"><Clock3/><h3>Member registration is not open</h3><p>Applications are accepted only during dates scheduled by the election administrator.</p><a className="primary" href="/public/timetable">View Election Timetable</a></div>:<>
    {result?.error&&<div className="alert error">{result.error}</div>}<form className="form-grid" onSubmit={submit}>
    <label className="span-2">Election<select required value={registrationElectionId} onChange={event=>setRegistrationElectionId(event.target.value)}>{registrationElections.map(election=><option key={election.id} value={election.id}>{safeText(election.name)}</option>)}</select></label>
    <label>Full name<input required value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
    <label>Gender<select required value={form.gender} onChange={e=>setForm({...form,gender:e.target.value})}><option value="">Select</option><option>Male</option><option>Female</option></select></label>
    <label>Date of birth<input type="date" required value={form.dateOfBirth} onChange={e=>setForm({...form,dateOfBirth:e.target.value})}/></label>
    <label>Phone number<input required value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label>
    <label>Email address<input required type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label>
    <label>County<input required value={form.county} onChange={e=>setForm({...form,county:e.target.value})}/></label>
    <label>District<input value={form.district} onChange={e=>setForm({...form,district:e.target.value})}/></label>
    <label>Institution<input required value={form.institution} onChange={e=>setForm({...form,institution:e.target.value})}/></label>
    <label>Course of study<input value={form.course} onChange={e=>setForm({...form,course:e.target.value})}/></label>
    <label>Year of study<select value={form.year} onChange={e=>setForm({...form,year:e.target.value})}><option value="">Select</option><option>1st</option><option>2nd</option><option>3rd</option><option>4th</option><option>Graduate</option></select></label>
    <label className="span-2">Passport photograph<input type="file" accept=".jpg,.jpeg,.png" onChange={e=>setPassport(e.target.files?.[0]||null)}/></label>
    <div className="form-actions"><button className="primary" type="submit">Submit Application</button></div>
  </form></>}
  </section></main><PublicFooter/></>;
}

function PublicCandidateApplication() {
  const [identity,setIdentity]=useState({membershipId:'',email:'',dateOfBirth:''});
  const [verification,setVerification]=useState(null);
  const [application,setApplication]=useState({positionId:'',partyName:'',biography:'',manifesto:'',declaration:false});
  const [documents,setDocuments]=useState([]);
  const [partyLogo,setPartyLogo]=useState(null), [candidatePhoto,setCandidatePhoto]=useState(null);
  const [error,setError]=useState('');
  const [submitting,setSubmitting]=useState(false);
  const [result,setResult]=useState(null);
  const [candidateElections,setCandidateElections]=useState([]);
  const [candidateElectionId,setCandidateElectionId]=useState('');
  useEffect(()=>{
    let active=true;
    const refresh=()=>api('/api/public/timetable')
      .then(data=>{if(active){const open=(data.elections||[]).filter(election=>election.schedules?.candidate?.status==='Open');setCandidateElections(open);setCandidateElectionId(current=>open.some(election=>String(election.id)===current)?current:(open[0]?String(open[0].id):''));}})
      .catch(()=>{if(active)setCandidateElections([])});
    refresh();
    const timer=setInterval(refresh,30000);
    return ()=>{active=false;clearInterval(timer)};
  },[]);
  const verify=async e=>{
    e.preventDefault();
    setError('');
    try {
      const data=await api('/api/public/candidate-applications/verify',{method:'POST',body:JSON.stringify({...identity,electionId:Number(candidateElectionId)})});
      setVerification(data);
      setApplication(current=>({...current,positionId:data.positions?.[0]?.id||''}));
    } catch(err) {
      setError(err.message);
    }
  };
  const submit=async e=>{
    e.preventDefault();
    if(!application.declaration){setError('Please accept the candidate declaration.');return;}
    setSubmitting(true);
    setError('');
    const body=new FormData();
    Object.entries({...application,declaration:'true'}).forEach(([key,value])=>body.append(key,String(value)));
    Array.from(documents).forEach(file=>body.append('documents',file));
    if(partyLogo)body.append('partyLogo',partyLogo);
    if(candidatePhoto)body.append('candidatePhoto',candidatePhoto);
    try {
      const data=await api('/api/public/candidate-applications',{
        method:'POST',
        body,
        headers:{Authorization:`Bearer ${verification.token}`},
      });
      setResult(data);
    } catch(err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };
  return <><PublicBrand/><main className="public-page"><PageHeader title="Candidate Registration" subtitle="Verify your approved membership before applying"/><section className="panel">
    {!candidateElections.length?<div className="empty-state"><Clock3/><h3>Candidate registration is not yet open</h3><p>Visit the Election Timetable for the scheduled opening time.</p><a className="primary" href="/public/timetable">Visit Election Timetable</a></div>:result?<div className="success-state"><CheckCircle2/><h2>Candidate application submitted</h2><p>Application ID</p><b>{result.applicationId}</b><p>Status: {result.status}</p><a className="primary" href="/public/candidate-status">Track Application</a></div>:<>
      {error&&<div className="alert error">{error}</div>}
      {!verification?<form className="form-grid" onSubmit={verify}>
        <p className="span-2">Candidate registration is open. Verify the email, Membership ID, and date of birth on your approved member registration.</p>
        <label className="span-2">Election<select required value={candidateElectionId} onChange={event=>setCandidateElectionId(event.target.value)}>{candidateElections.map(election=><option key={election.id} value={election.id}>{safeText(election.name)}</option>)}</select></label>
        <label>Membership ID<input required value={identity.membershipId} onChange={e=>setIdentity({...identity,membershipId:e.target.value})}/></label>
        <label>Email address<input required type="email" value={identity.email} onChange={e=>setIdentity({...identity,email:e.target.value})}/></label>
        <label>Date of birth<input required type="date" value={identity.dateOfBirth} onChange={e=>setIdentity({...identity,dateOfBirth:e.target.value})}/></label>
        <div className="form-actions"><button className="primary">Verify Membership</button></div>
      </form>:<form className="form-grid" onSubmit={submit}>
        <div className="span-2 status-result">Verified member: <b>{safeText(verification.member.name)}</b> · {safeText(verification.member.membershipId)}</div>
        <label className="span-2">Position<select required value={application.positionId} onChange={e=>setApplication({...application,positionId:e.target.value})}><option value="">Select position</option>{verification.positions.map(position=><option value={position.id} key={position.id}>{safeText(position.name)}</option>)}</select></label>
        <label>Party name<input value={application.partyName} onChange={e=>setApplication({...application,partyName:e.target.value})}/></label>
        <label>Party logo (JPG/PNG)<input type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" onChange={e=>setPartyLogo(e.target.files?.[0]||null)}/></label>
        <label>Candidate photo (JPG/PNG)<input type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" onChange={e=>setCandidatePhoto(e.target.files?.[0]||null)}/></label>
        <label className="span-2">Biography<textarea required value={application.biography} onChange={e=>setApplication({...application,biography:e.target.value})}/></label>
        <label className="span-2">Manifesto<textarea required value={application.manifesto} onChange={e=>setApplication({...application,manifesto:e.target.value})}/></label>
        <label className="span-2">Supporting documents<input type="file" accept=".pdf,.jpg,.jpeg,.png" multiple onChange={e=>setDocuments(e.target.files)}/></label>
        <label className="span-2 declaration"><input type="checkbox" checked={application.declaration} onChange={e=>setApplication({...application,declaration:e.target.checked})}/> I declare that the information provided is true and complete.</label>
        <div className="form-actions"><button type="button" className="secondary" onClick={()=>{setVerification(null);setError('');}}>Back</button><button className="primary" disabled={submitting}>{submitting?'Submitting...':'Submit Candidate Application'}</button></div>
      </form>}
    </>}
  </section></main><PublicFooter/></>;
}

function PublicCandidateStatus() {
  const [applicationId,setApplicationId]=useState('');
  const [result,setResult]=useState(null);
  const check=async e=>{
    e.preventDefault();
    try{setResult(await api(`/api/public/candidate-application-status/${encodeURIComponent(applicationId.trim())}`));}
    catch(error){setResult({error:error.message});}
  };
  return <><PublicBrand/><main className="public-page"><PageHeader title="Track Candidate Application" subtitle="Enter the application ID provided after submission"/><section className="panel">
    <form className="status-form" onSubmit={check}><input required placeholder="LSA-C-2026-XXXXXXXX" value={applicationId} onChange={e=>setApplicationId(e.target.value)}/><button className="primary">Check Status</button></form>
    {result&&<div className={result.error?'alert error':'status-result'}>{result.error||<><b>{result.applicationId}</b> · {safeText(result.name)} · {safeText(result.position)} · {safeText(result.status)}{result.correction&&<p>Correction required: {safeText(result.correction)}</p>}</>}</div>}
  </section></main><PublicFooter/></>;
}

function PublicVote() {
  const [identity,setIdentity]=useState({membershipId:'',email:'',dateOfBirth:''});
  const [openElections,setOpenElections]=useState([]);
  const [electionId,setElectionId]=useState('');
  const [ballot,setBallot]=useState(null);
  const [token,setToken]=useState('');
  const [selections,setSelections]=useState({});
  const [error,setError]=useState('');
  const [receipt,setReceipt]=useState('');
  const [submitting,setSubmitting]=useState(false);
  useEffect(()=>{
    let active=true;
    const refresh=()=>api('/api/public/timetable').then(data=>{
      if(!active)return;
      const open=(data.elections||[]).filter(election=>election.schedules?.voting?.status==='Open');
      setOpenElections(open);
      setElectionId(current=>open.some(election=>String(election.id)===current)?current:(open[0]?String(open[0].id):''));
    }).catch(()=>{if(active)setOpenElections([])});
    refresh();
    const timer=setInterval(refresh,30000);
    return ()=>{active=false;clearInterval(timer)};
  },[]);
  const verify=async e=>{
    e.preventDefault();
    setError('');
    try{
      const data=await api('/api/public/voting/verify',{method:'POST',body:JSON.stringify({...identity,electionId:Number(electionId)})});
      setBallot(data);
      setToken(data.token);
      setSelections({});
    }catch(err){setError(err.message);}
  };
  const submit=async()=>{
    setError('');
    setSubmitting(true);
    try{
      const data=await api('/api/public/voting/submit',{
        method:'POST',
        body:JSON.stringify({selections}),
        headers:{Authorization:`Bearer ${token}`},
      });
      setReceipt(data.receipt);
      setBallot(null);
      setToken('');
    }catch(err){setError(err.message);}
    finally{setSubmitting(false);}
  };
  const positions=Array.isArray(ballot?.positions)?ballot.positions:[];
  const complete=positions.length>0&&positions.every(position=>selections[position.id]);
  return <><PublicBrand/><main className="public-page"><PageHeader title="Cast Your Vote" subtitle={ballot?.election?.name||'Verify your membership to open the election ballot'}/><section className="panel">
    {error&&<div className="alert error">{error}</div>}
    {receipt?<div className="success-state"><CheckCircle2/><h2>Your vote was submitted</h2><p>Confirmation receipt</p><b>{receipt}</b><p>Your selections are recorded as an anonymous ballot.</p></div>:!ballot?openElections.length?<form className="form-grid" onSubmit={verify}>
      <p className="span-2">Enter your registered email, Membership ID, and date of birth. Eligible members may vote once while voting is open.</p>
      <label className="span-2">Election<select required value={electionId} onChange={event=>setElectionId(event.target.value)}>{openElections.map(election=><option key={election.id} value={election.id}>{safeText(election.name)}</option>)}</select></label>
      <label>Membership ID<input required value={identity.membershipId} onChange={e=>setIdentity({...identity,membershipId:e.target.value})}/></label>
      <label>Email address<input required type="email" value={identity.email} onChange={e=>setIdentity({...identity,email:e.target.value})}/></label>
      <label>Date of birth<input required type="date" value={identity.dateOfBirth} onChange={e=>setIdentity({...identity,dateOfBirth:e.target.value})}/></label>
      <div className="form-actions"><button className="primary">Verify and Continue</button></div>
    </form>:<div className="empty-state"><Vote/><h3>Voting is not currently open</h3><p>Voting will open automatically during the schedule selected by the election administrator.</p><a className="primary" href="/public/timetable">View Election Timetable</a></div>:<>
      <div className="status-result">Membership verified. Select one candidate for every position.</div>
      {positions.map((position,index)=><section className="panel ballot-position" key={position.id}><div className="position-title"><span>{index+1}</span><h3>{safeText(position.name)}</h3></div><div className="candidate-grid">{position.candidates.map(candidate=><label className={`candidate-card ${selections[position.id]===candidate.id?'selected':''}`} key={candidate.id}><input type="radio" name={`public-position-${position.id}`} checked={selections[position.id]===candidate.id} onChange={()=>setSelections(current=>({...current,[position.id]:candidate.id}))}/><div><b>{safeText(candidate.name)}</b><span>{safeText(candidate.biography)||safeText(candidate.manifesto)}</span></div></label>)}</div></section>)}
      <div className="form-actions"><button className="primary" disabled={!complete||submitting} onClick={submit}>{submitting?'Submitting...':'Submit My Vote'}</button></div>
    </>}
  </section></main><PublicFooter/></>;
}

function PublicStatus() {
  const [reference,setReference]=useState('');
  const [result,setResult]=useState(null);
  const check=async e=>{e.preventDefault();try{setResult(await api(`/api/public/member-status/${encodeURIComponent(reference)}`));}catch(error){setResult({error:error.message});}};
  return <><PublicBrand/><main className="public-page"><PageHeader title="Check Registration Status" subtitle="Enter your application reference"/><section className="panel"><form className="status-form" onSubmit={check}><input required placeholder="LSA-M-2026-00001" value={reference} onChange={e=>setReference(e.target.value)}/><button className="primary">Check Status</button></form>{result&&<div className={result.error?'alert error':'status-result'}>{result.error||`Reference: ${result.reference} | Status: ${result.status} | Membership ID: ${result.membershipId||'Pending'}${result.correction?` | Correction: ${result.correction}`:''}`}</div>}</section></main><PublicFooter/></>;
}

function PublicAbout() {
  return <><PublicBrand/><main className="public-page"><PageHeader title="About the Election" subtitle="Information for Lofa Students Association members"/><section className="panel"><h2>Free, transparent and credible elections</h2><p>The LOFA Students Association Online Election Management System provides scheduled membership registration, candidate applications, identity-verified voting, live administrative results, and published final results.</p><p>Public visitors can review approved candidates and election dates. Members use their registered details to apply as candidates or cast a vote; member accounts are not required.</p></section><section className="public-feature-grid" style={{margin:'16px 0',padding:0}}><article><Users/><h3>Membership</h3><p>Submit an application during the administrator-scheduled registration period.</p></article><article><UserPlus/><h3>Candidates</h3><p>Approved members may verify their identity and track candidate applications by application ID.</p></article><article><Vote/><h3>Voting</h3><p>Eligible members verify their registered email, Membership ID, and date of birth to vote.</p></article></section></main><PublicFooter/></>;
}

function PublicContact() {
  const emptyForm = { name: '', email: '', subject: '', message: '' };
  const [form,setForm]=useState(emptyForm);
  const [result,setResult]=useState(null);
  const [submitting,setSubmitting]=useState(false);
  const submit=async e=>{
    e.preventDefault();
    setSubmitting(true);
    setResult(null);
    try {
      const response=await api('/api/public/contact-messages',{method:'POST',body:JSON.stringify(form)});
      setResult({message:response.message});
      setForm(emptyForm);
    } catch(error) {
      setResult({error:error.message});
    } finally {
      setSubmitting(false);
    }
  };
  return <><PublicBrand/><main className="public-page"><PageHeader title="Contact Election Committee" subtitle="Send a message to the election committee"/><section className="panel">
    {result?.message
      ? <div className="success-state"><CheckCircle2/><h2>Message sent</h2><p>{result.message}</p><button className="primary" onClick={()=>setResult(null)}>Send another message</button></div>
      : <><p>Use this form for membership, candidate, or election support. The election committee will review your message.</p>
        {result?.error&&<div className="alert error">{result.error}</div>}
        <form className="form-grid" onSubmit={submit}>
          <label>Your name<input required maxLength={120} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
          <label>Email address<input required type="email" maxLength={254} value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label>
          <label className="span-2">Subject<input required maxLength={160} value={form.subject} onChange={e=>setForm({...form,subject:e.target.value})}/></label>
          <label className="span-2">Message<textarea required maxLength={5000} value={form.message} onChange={e=>setForm({...form,message:e.target.value})}/></label>
          <div className="form-actions"><button className="primary" type="submit" disabled={submitting}>{submitting?'Sending...':'Send Message'}</button></div>
        </form>
      </>}
  </section></main><PublicFooter/></>;
}

const fetchContactMessages=async()=>{
  const data=await api('/api/contact-messages');
  return Array.isArray(data)?data:[];
};

function ContactMessages() {
  const [messages,setMessages]=useState([]);
  const [selectedId,setSelectedId]=useState(null);
  const [openMenuId,setOpenMenuId]=useState(null);
  const [search,setSearch]=useState('');
  const [statusFilter,setStatusFilter]=useState('all');
  const [fromDate,setFromDate]=useState('');
  const [toDate,setToDate]=useState('');
  const [page,setPage]=useState(1);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [savingId,setSavingId]=useState(null);
  const pageSize=8;
  const refresh=useCallback(async({showLoading=true}={})=>{
    if(showLoading)setLoading(true);
    try {
      setMessages(await fetchContactMessages());
      setError('');
    } catch(err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  },[]);
  useEffect(()=>{
    let active=true;
    fetchContactMessages()
      .then(data=>{if(active){setMessages(data);setError('');}})
      .catch(err=>{if(active)setError(err.message);})
      .finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[]);
  const filteredMessages=messages.filter(item=>{
    const query=search.trim().toLowerCase();
    const matchesText=!query||[item.name,item.email,item.subject].some(value=>String(value||'').toLowerCase().includes(query));
    const receivedDate=String(item.createdAt||'').slice(0,10);
    const matchesStatus=statusFilter==='all'
      ||(statusFilter==='archived'&&Boolean(item.archivedAt))
      ||(statusFilter==='unread'&&!item.readAt&&!item.archivedAt)
      ||(statusFilter==='read'&&Boolean(item.readAt)&&!item.archivedAt);
    return matchesText&&matchesStatus&&(!fromDate||receivedDate>=fromDate)&&(!toDate||receivedDate<=toDate);
  });
  const pageCount=Math.max(1,Math.ceil(filteredMessages.length/pageSize));
  const pageMessages=filteredMessages.slice((page-1)*pageSize,page*pageSize);
  const selectedMessage=messages.find(item=>item.id===selectedId)||null;
  const formatReceived=value=>{
    const date=new Date(value);
    return Number.isNaN(date.getTime())?'—':date.toLocaleString();
  };
  const performAction=async(message,action)=>{
    if(action==='delete'&&!window.confirm(`Permanently delete the message from ${safeText(message.name)}? This cannot be undone.`))return;
    setSavingId(message.id);
    setError('');
    setOpenMenuId(null);
    try {
      if(action==='delete'){
        await api(`/api/contact-messages/${message.id}`,{method:'DELETE'});
        setMessages(items=>items.filter(item=>item.id!==message.id));
        if(selectedId===message.id)setSelectedId(null);
      } else {
        const path=action==='read'?`/api/contact-messages/${message.id}/read`
          :action==='unread'?`/api/contact-messages/${message.id}/unread`
          :`/api/contact-messages/${message.id}/archive`;
        const body=action==='archive'?JSON.stringify({archived:!message.archivedAt}):undefined;
        const updated=await api(path,{method:'PUT',...(body?{body}:{})});
        setMessages(items=>items.map(item=>item.id===message.id?updated:item));
      }
    } catch(err) {
      setError(err.message);
    } finally {
      setSavingId(null);
    }
  };
  const unreadCount=messages.filter(item=>!item.readAt&&!item.archivedAt).length;
  const respondedCount=messages.filter(item=>item.archivedAt).length;
  const actionMenu=(item)=><div className="contact-row-menu">
    <button className="contact-menu-trigger" type="button" aria-label={`Actions for ${safeText(item.subject)}`} aria-expanded={openMenuId===item.id} onClick={event=>{event.stopPropagation();setOpenMenuId(openMenuId===item.id?null:item.id);}}><MoreVertical/></button>
    {openMenuId===item.id&&<div className="contact-menu-popover" role="menu">
      <button type="button" role="menuitem" onClick={()=>{setSelectedId(item.id);setOpenMenuId(null);}}><MailOpen/>View Message</button>
      <button type="button" role="menuitem" onClick={()=>performAction(item,item.readAt?'unread':'read')}><CheckCheck/>{item.readAt?'Mark as Unread':'Mark as Read'}</button>
      <button type="button" role="menuitem" onClick={()=>performAction(item,'archive')}><Archive/>{item.archivedAt?'Unarchive':'Archive'}</button>
      <button className="danger" type="button" role="menuitem" onClick={()=>performAction(item,'delete')}><Trash2/>Delete</button>
    </div>}
  </div>;
  return <>
    <PageHeader title="Contact Messages" subtitle="Manage messages submitted through the public contact form"/>
    {error&&<div className="alert error">{error}</div>}
    <div className="contact-summary-grid">
      <article className="contact-summary-card"><span className="contact-summary-icon navy"><Inbox/></span><div><small>Total Messages</small><strong>{messages.length}</strong></div></article>
      <article className="contact-summary-card"><span className="contact-summary-icon orange"><Mail/></span><div><small>Unread Messages</small><strong>{unreadCount}</strong></div></article>
      <article className="contact-summary-card" title="Messages archived as handled"><span className="contact-summary-icon green"><CheckCheck/></span><div><small>Responded Messages</small><strong>{respondedCount}</strong></div></article>
    </div>
    <section className="panel contact-inbox-panel">
      <div className="contact-toolbar">
        <label className="contact-search"><Search/><input aria-label="Search contact messages" placeholder="Search name, email, or subject" value={search} onChange={event=>{setPage(1);setSearch(event.target.value);}}/></label>
        <label className="contact-filter"><span>Status</span><select aria-label="Filter by message status" value={statusFilter} onChange={event=>{setPage(1);setStatusFilter(event.target.value);}}><option value="all">All messages</option><option value="unread">Unread</option><option value="read">Read</option><option value="archived">Archived</option></select></label>
        <label className="contact-date-filter"><span>From</span><input aria-label="Received from date" type="date" value={fromDate} onChange={event=>{setPage(1);setFromDate(event.target.value);}}/></label>
        <label className="contact-date-filter"><span>To</span><input aria-label="Received to date" type="date" value={toDate} onChange={event=>{setPage(1);setToDate(event.target.value);}}/></label>
        <button className="secondary contact-refresh" type="button" onClick={refresh} disabled={loading}><RefreshCw className={loading?'spinning':''}/>Refresh</button>
      </div>
      <div className="contact-workspace">
        <section className="contact-list">
          <div className="contact-list-heading"><div><h2>Inbox</h2><span>{filteredMessages.length} message{filteredMessages.length===1?'':'s'}</span></div></div>
          {loading?<div className="contact-empty">Loading messages...</div>:<div className="contact-table-wrap"><table className="contact-table">
            <thead><tr><th>Sender</th><th>Email</th><th>Subject</th><th>Date received</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>{pageMessages.length?pageMessages.map(item=><tr className={`${item.readAt?'':'unread'} ${selectedId===item.id?'selected':''}`} key={item.id} onClick={()=>setSelectedId(item.id)}>
              <td data-label="Sender"><strong>{safeText(item.name)}</strong></td>
              <td data-label="Email"><a href={`mailto:${encodeURIComponent(safeText(item.email))}`} onClick={event=>event.stopPropagation()}>{safeText(item.email)}</a></td>
              <td data-label="Subject"><button className="contact-subject" type="button" onClick={event=>{event.stopPropagation();setSelectedId(item.id);}}>{safeText(item.subject)}</button></td>
              <td data-label="Date received">{formatReceived(item.createdAt)}</td>
              <td data-label="Status"><span className={`contact-status ${item.archivedAt?'archived':item.readAt?'read':'unread'}`}>{item.archivedAt?'Archived':item.readAt?'Read':'Unread'}</span></td>
              <td data-label="Actions" onClick={event=>event.stopPropagation()}>{actionMenu(item)}</td>
            </tr>):<tr><td className="contact-empty" colSpan="6">{messages.length?'No messages match these filters.':'No contact messages yet.'}</td></tr>}</tbody>
          </table></div>}
          <div className="contact-pagination"><span>Page {page} of {pageCount}</span><div><button className="secondary" type="button" aria-label="Previous page" disabled={page<=1} onClick={()=>setPage(value=>Math.max(1,value-1))}><ChevronLeft/>Previous</button><button className="secondary" type="button" aria-label="Next page" disabled={page>=pageCount} onClick={()=>setPage(value=>Math.min(pageCount,value+1))}>Next<ChevronRight/></button></div></div>
        </section>
        <aside className="contact-details">
          {selectedMessage?<><div className="contact-details-heading"><div><span>MESSAGE DETAILS</span><h2>{safeText(selectedMessage.subject)}</h2></div><button className="contact-close-details" aria-label="Close message details" type="button" onClick={()=>setSelectedId(null)}><X/></button></div>
            <span className={`contact-status ${selectedMessage.archivedAt?'archived':selectedMessage.readAt?'read':'unread'}`}>{selectedMessage.archivedAt?'Archived':selectedMessage.readAt?'Read':'Unread'}</span>
            <dl className="contact-sender-details"><div><dt>From</dt><dd>{safeText(selectedMessage.name)}</dd></div><div><dt>Email</dt><dd><a href={`mailto:${encodeURIComponent(safeText(selectedMessage.email))}`}>{safeText(selectedMessage.email)}</a></dd></div><div><dt>Date received</dt><dd>{formatReceived(selectedMessage.createdAt)}</dd></div></dl>
            <div className="contact-full-message"><h3>Message</h3><p>{safeText(selectedMessage.message)}</p></div>
            <div className="contact-detail-actions">
              <button className="secondary" type="button" disabled={savingId===selectedMessage.id} onClick={()=>performAction(selectedMessage,selectedMessage.readAt?'unread':'read')}><CheckCheck/>{selectedMessage.readAt?'Mark as Unread':'Mark as Read'}</button>
              <button className="secondary" type="button" disabled={savingId===selectedMessage.id} onClick={()=>performAction(selectedMessage,'archive')}><Archive/>{selectedMessage.archivedAt?'Unarchive':'Archive'}</button>
              <button className="danger-button" type="button" disabled={savingId===selectedMessage.id} onClick={()=>performAction(selectedMessage,'delete')}><Trash2/>Delete</button>
            </div>
          </>:<div className="contact-details-empty"><MailOpen/><h3>Message details</h3><p>Select a message to view the sender and full message.</p></div>}
        </aside>
      </div>
    </section>
  </>;
}

function PublicFinalResults() {
  const [elections,setElections]=useState([]);
  useEffect(()=>{api('/api/public/elections').then(data=>setElections(Array.isArray(data)?data:[])).catch(()=>setElections([]));},[]);
  const published=elections.filter(e=>e.published);
  return <><PublicBrand/><main className="public-page"><PageHeader title="Final Results" subtitle="Published certified election results"/>{published.length?published.map(e=><section className="panel" key={e.id}><h2>{safeText(e.name)}</h2><a className="primary" href={`/public/final/${e.id}`}>View Certified Results</a></section>):<section className="panel empty-state"><Trophy/><h3>No final results have been published</h3><p>Final results become available only after verification and certification.</p></section>}</main><PublicFooter/></>;
}

function PublicHome() {
  const [elections,setElections]=useState([]);
  const [candidates,setCandidates]=useState([]);
  useEffect(()=>{api('/api/public/elections').then(data=>setElections(Array.isArray(data)?data:[])).catch(()=>setElections([]));api('/api/public/candidates').then(data=>setCandidates(Array.isArray(data)?data.flatMap(p=>p.candidates||[]):[])).catch(()=>setCandidates([]));},[]);
  const election=elections[0];
  return <><PublicBrand/><main className="public-home"><section className="public-hero"><div><span className="public-kicker">OFFICIAL ELECTION INFORMATION</span><h1>LOFA STUDENTS ASSOCIATION</h1><h2>ONLINE ELECTION MANAGEMENT SYSTEM</h2><p>Register. Apply. Vote. Track results.</p><div className="public-actions"><a className="primary" href="/public/register">REGISTER AS A MEMBER</a><a className="public-secondary" href="/public/candidate-registration">CANDIDATE REGISTRATION</a><a className="public-secondary" href="/public/vote">CAST YOUR VOTE</a><a className="public-secondary" href="/public/candidates">VIEW CANDIDATES</a><a className="public-secondary" href="/public/final-results">VIEW FINAL RESULTS</a></div></div><div className="public-election-card"><span>Current Election</span><h3>{safeText(election?.name)||'Election schedule pending'}</h3><b>{safeText(election?.status)||'Upcoming'}</b></div></section><section className="public-feature-grid"><article><CalendarDays/><h3>Election Timetable</h3><p>View official membership, nomination and voting dates.</p><a href="/public/timetable">View timetable</a></article><article><UserPlus/><h3>Candidate Registration</h3><p>Verify your approved membership and submit an application.</p><a href="/public/candidate-registration">Apply as a candidate</a><br/><a href="/public/candidate-status">Track an application</a></article><article><Vote/><h3>Cast Your Vote</h3><p>Eligible members can verify their identity and vote once.</p><a href="/public/vote">Go to ballot</a></article></section>{candidates.length>0&&<section className="public-preview"><h2>Approved Candidates</h2><div className="public-candidate-grid">{candidates.slice(0,6).map(candidate=><article className="public-candidate" key={candidate.id}><div className="candidate-avatar">{safeText(candidate.name).split(' ').map(x=>x[0]).join('').slice(0,2)||'C'}</div><h3>{safeText(candidate.name)}</h3><p>{safeText(candidate.position)}</p></article>)}</div></section>}</main><PublicFooter/></>;
}

function PublicShell() {
  const path=window.location.pathname;
  if(path==='/reset-password') return <PasswordReset />;
  if(path==='/public/candidate-registration') return <PublicCandidateApplication />;
  if(path==='/public/candidate-status') return <PublicCandidateStatus />;
  if(path==='/public/vote') return <PublicVote />;
  if(path.startsWith('/public/candidates')) return <PublicCandidates />;
  if(path.startsWith('/public/timetable')) return <PublicTimetable />;
  if(path.startsWith('/public/register')) return <PublicRegistration />;
  if(path.startsWith('/public/status')) return <PublicStatus />;
  if(path.startsWith('/public/about')) return <PublicAbout />;
  if(path.startsWith('/public/contact')) return <PublicContact />;
  if(path.startsWith('/public/final-results')) return <PublicFinalResults />;
  if(path.startsWith('/public/final/')) {
    const id=path.split('/').pop();
    return <PublicFinal electionId={id}/>;
  }
  return <PublicHome />;
}

function PublicFinal({ electionId }) {
  const [data,setData]=useState(null);
  const [error,setError]=useState('');
  useEffect(()=>{api(`/api/public/final-results/${electionId}`).then(setData).catch(err=>setError(err.message));},[electionId]);
  useEffect(()=>{
    if(data?.election?.name) {
      setPageSeo(window.location.pathname.replace(/\/+$/, '') || '/',{
        title:`${safeText(data.election.name)} Certified Results | Lofa Students Association`,
        description:`Official certified election results for ${safeText(data.election.name)} from the Lofa Students Association.`,
        indexable:true,
      });
    }
  },[data]);
  return <><PublicBrand/><main className="public-page"><PageHeader title="Published Final Results" subtitle="Certified official election results"/>{error&&<section className="panel empty-state"><Trophy/><h3>{error}</h3></section>} {data&&<><section className="panel"><h2>{safeText(data.election?.name)}</h2><p>{data.ballotsSubmitted} ballots submitted · {data.turnout}% turnout</p></section>{(Array.isArray(data.positions)?data.positions:[]).map(position=><section className="panel" key={position.id}><h3>{position.name}</h3>{position.candidates.map(candidate=><div className="public-result-row" key={candidate.id}><b>{candidate.name}</b><span>{candidate.votes} votes · {candidate.percentage}%</span></div>)}</section>)}</>}</main><PublicFooter/></>;
}

export default function App() {
  const getStoredUser = () => {
    try {
      for (const storage of [localStorage, sessionStorage]) {
        const stored = storage.getItem('lofa-user');
        const token = storage.getItem('lofa-token');
        if (!stored || !token) continue;
        const user = JSON.parse(stored);
        if (['admin','superadmin'].includes(user.role)) return user;
      }
      localStorage.removeItem('lofa-member-token');
      localStorage.removeItem('lofa-member-user');
      return null;
    } catch {
      return null;
    }
  };
  const [user,setUser]=useState(getStoredUser);
  const [page,setPage]=useState(() => localStorage.getItem('lofa-page') || 'Dashboard');
  const [mobile,setMobile]=useState(false);
  const [notifications,setNotifications]=useState([]);
  const [notificationsOpen,setNotificationsOpen]=useState(false);
  const path=window.location.pathname.replace(/\/+$/, '') || '/';
  useEffect(() => {
    localStorage.setItem('lofa-page', page);
  }, [page]);
  useEffect(() => {
    setPageSeo(path);
  }, [path]);
  useEffect(() => {
    if(!user) return;
    const loadNotifications=()=>api('/api/notifications').then(data=>setNotifications(Array.isArray(data)?data:[])).catch(()=>setNotifications([]));
    loadNotifications();
    const socket=io(SOCKET_API||window.location.origin);
    socket.on('notification', loadNotifications);
    const timer=setInterval(loadNotifications,30000);
    return()=>{socket.disconnect();clearInterval(timer)};
  }, [user]);
  if(path==='/' || path.startsWith('/public') || path==='/reset-password') return <PublicShell />;
  if(path.startsWith('/login')||path.startsWith('/member')) return <Login/>;
  const logout=()=>{
    localStorage.removeItem('lofa-token');
    localStorage.removeItem('lofa-user');
    sessionStorage.removeItem('lofa-token');
    sessionStorage.removeItem('lofa-user');
    setUser(null);
  };
  if(!user) return <Login/>;
  const render=()=>{switch(page){case'Dashboard':return<Dashboard setPage={setPage}/>;case'Member Registration':return<Members/>;case'Candidate Registration':return<Candidates/>;case'Position Management':return<Positions/>;case'Election Management':return<Elections/>;case'Election & Voting':return<Ballot/>;case'Live Results':return<Results/>;case'Final Results':return<Results final/>;case'Contact Messages':return<ContactMessages/>;default:return<GenericPage name={page}/>}};
  const initials=safeText(user?.name).split(' ').filter(Boolean).map(x=>x[0]).join('').slice(0,2).toUpperCase()||'EA';
  const unreadCount=notifications.filter(item=>!item?.read).length;
  const unreadContactCount=notifications.filter(item=>item.type==='contact'&&!item.read).length;
  const markNotificationRead=(id)=>api(`/api/notifications/${id}/read`,{method:'PUT'}).then(()=>setNotifications(items=>items.map(item=>item.id===id?{...item,read:true}:item))).catch(()=>{});
  const openNotification=item=>{
    markNotificationRead(item.id);
    if(item.type==='contact') setPage('Contact Messages');
    setNotificationsOpen(false);
  };
  return <div className="app-shell">
    {mobile&&<button className="mobile-overlay" onClick={()=>setMobile(false)} />}
    <aside className={mobile?'sidebar open':'sidebar'}><div className="sidebar-brand"><div className="crest flag-crest"><img src="/lofa-flag.png" alt="Lofa Students Association flag"/></div><div><strong>LOFA STUDENTS</strong><span>ASSOCIATION</span></div><button className="mobile-close" onClick={()=>setMobile(false)}><X/></button></div>
      <nav>{menu.filter(([label])=>label!=='Contact Messages'||['admin','superadmin'].includes(user.role)).map(([label,Icon])=>{const active=page===label;return <button key={label} className={active?'active':''} onClick={()=>{setPage(label);setMobile(false)}}><Icon/><span>{label}</span>{label==='Contact Messages'&&unreadContactCount>0&&<b className="sidebar-count">{unreadContactCount}</b>}</button>})}</nav>
      <button className="logout" onClick={logout}><LogOut/><span>Logout</span></button>
    </aside>
    <div className="workspace"><header className="topbar"><button className="menu-button" onClick={()=>setMobile(true)}><Menu/></button><Logo/><div className="top-actions"><div className="notification-wrap"><button className="notification-button" onClick={()=>setNotificationsOpen(open=>!open)} aria-label="Notifications"><Bell />{unreadCount>0&&<span className="notification-count">{unreadCount}</span>}</button>{notificationsOpen&&<div className="notification-panel"><div className="notification-head"><b>Notifications</b><button onClick={()=>setNotificationsOpen(false)}>Close</button></div>{notifications.length?notifications.map(item=><button className={`notification-item ${item.read?'read':''}`} key={item.id} onClick={()=>openNotification(item)}><b>{safeText(item.title)}</b><span>{safeText(item.message)}</span><small>{safeText(item.time)}</small></button>):<div className="notification-empty">No notifications</div>}</div>}</div><div className="admin-avatar">{initials}</div></div></header><main className="content"><PageErrorBoundary key={page}>{render()}</PageErrorBoundary></main></div>
  </div>;
}
