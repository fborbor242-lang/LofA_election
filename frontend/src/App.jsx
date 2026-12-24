import { Component, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import {
  LayoutDashboard, Users, UserPlus, BriefcaseBusiness, CalendarDays, Vote,
  Activity, Trophy, FileText, ShieldCheck, Settings, LogOut, Search,
  Download, Plus, CheckCircle2, XCircle, Menu, X, Bell, ChevronRight,
  TrendingUp, UserCheck, Clock3, ReceiptText, Printer
} from 'lucide-react';
import './index.css';

const API = '';
const safeText = value => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const statusClass = value => safeText(value).toLowerCase().replaceAll(' ', '-');
const menu = [
  ['Dashboard', LayoutDashboard], ['Member Registration', Users], ['Candidate Registration', UserPlus],
  ['Position Management', BriefcaseBusiness], ['Election Management', CalendarDays],
  ['Election & Voting', Vote], ['Live Results', Activity], ['Final Results', Trophy],
  ['Reports', FileText], ['Audit Logs', ShieldCheck], ['Settings', Settings],
];

function api(path, options = {}) {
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
      if (!r.ok) throw new Error(data.error || 'Request failed');
      return data;
    } catch (error) {
      clearTimeout(timeout);
      if (attempt < 2 && (error.name === 'AbortError' || error instanceof TypeError)) {
        await new Promise(resolve => setTimeout(resolve, 1500));
        return request(attempt + 1);
      }
      throw new Error('Cannot reach the server. Please wait a moment and try again.');
    }
  };
  return request(1);
}

function Logo() {
  return <div className="brand"><div className="crest">LSA</div><div><strong>LOFA STUDENTS ASSOCIATION</strong><span>ONLINE ELECTION MANAGEMENT SYSTEM</span></div></div>;
}

function Login({ onLogin }) {
  const [email, setEmail] = useState('admin@lofa.org');
  const [password, setPassword] = useState('Admin@123');
  const [error, setError] = useState('');
  const submit = async e => {
    e.preventDefault();
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      localStorage.setItem('lofa-token', data.token);
      localStorage.setItem('lofa-user', JSON.stringify(data.user));
      sessionStorage.setItem('lofa-token', data.token);
      sessionStorage.setItem('lofa-user', JSON.stringify(data.user));
      onLogin(data.user);
    } catch (err) { setError(err.message); }
  };
  return <main className="login-page"><form className="login-card" onSubmit={submit}>
    <div className="login-logo"><div className="crest large">LSA</div><h1>LOFA STUDENTS ASSOCIATION</h1><p>ONLINE ELECTION MANAGEMENT SYSTEM</p></div>
    <h2>Administrator Sign In</h2>
    {error && <div className="alert error">{error}</div>}
    <label>Email address<input type="email" value={email} onChange={e => setEmail(e.target.value)} required /></label>
    <label>Password<input type="password" value={password} onChange={e => setPassword(e.target.value)} required /></label>
    <button className="primary full" type="submit">Sign In</button>
  </form></main>;
}

function Modal({ title, onClose, children }) {
  return <div className="modal-backdrop"><div className="modal"><div className="modal-head"><h3>{title}</h3><button className="icon-button" onClick={onClose}><X /></button></div>{children}</div></div>;
}

function PageHeader({ title, subtitle, action }) {
  return <div className="page-header"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action}</div>;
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

function DataTable({ columns, rows, empty = 'No records found' }) {
  const safeRows = Array.isArray(rows) ? rows : [];
  return <div className="table-wrap"><table><thead><tr>{columns.map(c => <th key={c}>{c}</th>)}</tr></thead><tbody>
    {safeRows.length ? safeRows.map((row, i) => <tr key={row?.id || i}>{columns.map(c => <td key={c}>{row?.[c] ?? '—'}</td>)}</tr>) : <tr><td className="empty" colSpan={columns.length}>{empty}</td></tr>}
  </tbody></table></div>;
}

function Members() {
  const [rows, setRows] = useState([]), [q, setQ] = useState(''), [open, setOpen] = useState(false);
  const load = () => api(`/api/members?q=${encodeURIComponent(q)}`).then(data => setRows(Array.isArray(data) ? data : [])).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  const [form, setForm] = useState({ name: '', membershipId: '', gender: '', phone: '', email: '', county: '', district: '', institution: '', course: '', year: '', status: 'Pending' });
  const submit = e => { e.preventDefault(); api('/api/members', { method: 'POST', body: JSON.stringify(form) }).then(() => { setOpen(false); load(); }).catch(err => alert(err.message)); };
  const updateStatus = (row, status) => api(`/api/members/${row.id}`, { method: 'PUT', body: JSON.stringify({ status }) }).then(load);
  return <>
    <PageHeader title="Member Registration" subtitle="Register and manage association members" action={<button className="primary" onClick={() => setOpen(true)}><Plus /> Register Member</button>} />
    <section className="panel"><div className="toolbar"><div className="search-box"><Search /><input value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === 'Enter' && load()} placeholder="Search name, ID or county" /><button onClick={load}>Search</button></div><button className="secondary"><Download /> Export</button></div>
      <DataTable columns={['name', 'membershipId', 'county', 'institution', 'status']} rows={rows.map(r => ({ ...r, status: <span className={`badge ${statusClass(r.status)}`}>{safeText(r.status)}</span>, name: r.name }))} />
    </section>
    {open && <Modal title="Register New Member" onClose={() => setOpen(false)}><form className="form-grid" onSubmit={submit}>
      {[['name','Full name'],['membershipId','Membership ID (optional)'],['phone','Phone number'],['email','Email address'],['county','County'],['district','District'],['institution','Institution'],['course','Course of study'],['year','Year of study']].map(([key,label]) => <label key={key}>{label}<input value={form[key]} onChange={e => setForm({...form,[key]:e.target.value})} required={key !== 'membershipId'} /></label>)}
      <label>Gender<select value={form.gender} onChange={e => setForm({...form,gender:e.target.value})}><option value="">Select</option><option>Male</option><option>Female</option></select></label>
      <div className="form-actions"><button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button><button className="primary" type="submit">Register Member</button></div>
    </form></Modal>}
  </>;
}

function Candidates() {
  const [rows,setRows]=useState([]), [positions,setPositions]=useState([]), [open,setOpen]=useState(false);
  const [form,setForm]=useState({name:'',membershipId:'',positionId:'',phone:'',email:'',biography:'',manifesto:''});
  const [documents,setDocuments]=useState([]);
  const [declaration,setDeclaration]=useState(false);
  const load=()=>Promise.all([api('/api/candidates'),api('/api/positions')]).then(([c,p])=>{setRows(Array.isArray(c)?c:[]);setPositions(Array.isArray(p)?p:[])}).catch(()=>{setRows([]);setPositions([])});
  useEffect(() => { load(); }, []);
  const submit=e=>{
    e.preventDefault();
    if(!declaration) return alert('You must accept the candidate declaration.');
    const body=new FormData();
    Object.entries({...form,positionId:Number(form.positionId),declaration:'true'}).forEach(([key,value])=>body.append(key,String(value)));
    Array.from(documents).forEach(file=>body.append('documents',file));
    api('/api/candidates',{method:'POST',body,headers:{}}).then(()=>{setOpen(false);setDocuments([]);setDeclaration(false);load()}).catch(err=>alert(err.message));
  };
  const setStatus=(row,status)=>api(`/api/candidates/${row.id}`,{method:'PUT',body:JSON.stringify({status})}).then(load);
  const downloadDocument=async document=>{
    const token=localStorage.getItem('lofa-token')||sessionStorage.getItem('lofa-token');
    const response=await fetch(`${API}${document.url}`,{headers:token?{Authorization:`Bearer ${token}`}:{},credentials:'include'});
    if(!response.ok) throw new Error('Could not download supporting document');
    const blob=await response.blob();
    const objectUrl=URL.createObjectURL(blob);
    const link=window.document.createElement('a');
    link.href=objectUrl;
    link.download=document.name||'candidate-document';
    link.click();
    URL.revokeObjectURL(objectUrl);
  };
  return <>
    <PageHeader title="Candidate Registration" subtitle="Nominate and approve candidates" action={<button className="primary" onClick={()=>setOpen(true)}><Plus/> Add Candidate</button>} />
    <section className="panel"><DataTable columns={['name','membershipId','position','status','documents','actions']} rows={rows.map(r=>({...r,status:<span className={`badge ${statusClass(r.status)}`}>{safeText(r.status)}</span>,documents:Array.isArray(r.documents)&&r.documents.length?<span>{r.documents.map((d,i)=><button className="document-link" key={d.url||i} onClick={()=>downloadDocument(d).catch(err=>alert(err.message))}>{safeText(d.name)}{i<r.documents.length-1?', ':''}</button>)}</span>:'—',actions:<div className="row-actions">{r.status!=='Approved'&&<button title="Approve" onClick={()=>setStatus(r,'Approved')}><CheckCircle2/></button>}<button title="Reject" onClick={()=>setStatus(r,'Rejected')}><XCircle/></button></div>}))} /></section>
    {open&&<Modal title="Candidate Nomination" onClose={()=>setOpen(false)}><form className="form-grid" onSubmit={submit}>
      <label>Candidate full name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required/></label>
      <label>Membership ID<input value={form.membershipId} onChange={e=>setForm({...form,membershipId:e.target.value})} required/></label>
      <label>Position<select value={form.positionId} onChange={e=>setForm({...form,positionId:e.target.value})} required><option value="">Select position</option>{positions.map(p=><option value={p?.id} key={p?.id}>{safeText(p?.name)}</option>)}</select></label>
      <label>Phone<input value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label>
      <label>Email<input type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label>
      <label className="span-2">Biography<textarea value={form.biography} onChange={e=>setForm({...form,biography:e.target.value})}/></label>
      <label className="span-2">Manifesto<textarea value={form.manifesto} onChange={e=>setForm({...form,manifesto:e.target.value})}/></label>
      <label className="span-2">Supporting documents <input type="file" accept=".pdf,.jpg,.jpeg,.png" multiple onChange={e=>setDocuments(e.target.files)} /></label>
      <label className="span-2 declaration"><input type="checkbox" checked={declaration} onChange={e=>setDeclaration(e.target.checked)} /> I declare that the information provided is true and complete.</label>
      <div className="form-actions"><button type="button" className="secondary" onClick={()=>setOpen(false)}>Cancel</button><button className="primary">Submit Nomination</button></div>
    </form></Modal>}
  </>;
}

function Positions() {
  const [rows,setRows]=useState([]),[open,setOpen]=useState(false),[name,setName]=useState('');
  const load=()=>api('/api/positions').then(data=>setRows(Array.isArray(data)?data:[])).catch(()=>setRows([])); useEffect(() => { load(); }, []);
  const submit=e=>{e.preventDefault();api('/api/positions',{method:'POST',body:JSON.stringify({name,order:rows.length+1})}).then(()=>{setOpen(false);setName('');load()})};
  return <><PageHeader title="Position Management" subtitle="Configure electoral positions and display order" action={<button className="primary" onClick={()=>setOpen(true)}><Plus/> Add Position</button>}/><section className="panel"><DataTable columns={['order','name','selection','status']} rows={rows.map(r=>({order:r.order,name:r.name,selection:r.selection,status:<span className="badge approved">{r.status}</span>}))}/></section>{open&&<Modal title="Create Position" onClose={()=>setOpen(false)}><form className="form-grid" onSubmit={submit}><label className="span-2">Position title<input value={name} onChange={e=>setName(e.target.value)} required/></label><div className="form-actions"><button type="button" className="secondary" onClick={()=>setOpen(false)}>Cancel</button><button className="primary">Create Position</button></div></form></Modal>}</>;
}

function Elections() {
  const [rows,setRows]=useState([]),[open,setOpen]=useState(false),[form,setForm]=useState({name:'',startDate:'',endDate:''});
  const load=()=>api('/api/elections').then(data=>setRows(Array.isArray(data)?data:[])).catch(()=>setRows([]));useEffect(() => { load(); }, []);
  const submit=e=>{e.preventDefault();api('/api/elections',{method:'POST',body:JSON.stringify(form)}).then(()=>{setOpen(false);load()})};
  const changeStatus=(e,status)=>api(`/api/elections/${e.id}`,{method:'PUT',body:JSON.stringify({status})}).then(load);
  return <><PageHeader title="Election Management" subtitle="Create, activate and monitor elections" action={<button className="primary" onClick={()=>setOpen(true)}><Plus/> Create Election</button>}/><section className="panel"><DataTable columns={['name','status','startDate','endDate','actions']} rows={rows.map(r=>({...r,status:<span className={`status ${statusClass(r.status)}`}>{safeText(r.status)}</span>,actions:<div className="row-actions">{r.status==='Draft'&&<button onClick={()=>changeStatus(r,'Upcoming')}>Activate</button>}{r.status==='Upcoming'&&<button onClick={()=>changeStatus(r,'Open')}>Open Voting</button>}{r.status==='Open'&&<button onClick={()=>changeStatus(r,'Closed')}>Close Voting</button>}</div>}))}/></section>{open&&<Modal title="Create Election" onClose={()=>setOpen(false)}><form className="form-grid" onSubmit={submit}><label className="span-2">Election name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} required/></label><label>Start date & time<input type="datetime-local" value={form.startDate} onChange={e=>setForm({...form,startDate:e.target.value})} required/></label><label>Closing date & time<input type="datetime-local" value={form.endDate} onChange={e=>setForm({...form,endDate:e.target.value})} required/></label><div className="form-actions"><button type="button" className="secondary" onClick={()=>setOpen(false)}>Cancel</button><button className="primary">Create Election</button></div></form></Modal>}</>;
}

function Ballot() {
  const [ballot,setBallot]=useState(null),[selections,setSelections]=useState({}),[step,setStep]=useState('ballot'),[receipt,setReceipt]=useState('');
  useEffect(()=>{
    api('/api/elections').then(es=>{
      if (!Array.isArray(es)) return;
      const openElection=es.find(e=>e?.status==='Open');
      if(openElection?.id) api(`/api/voting/ballot/${openElection.id}`).then(data=>setBallot(data&&typeof data==='object'?data:null)).catch(()=>setBallot(null));
    }).catch(()=>setBallot(null));
  },[]);
  const submit=async()=>{try{const data=await api('/api/voting/submit',{method:'POST',body:JSON.stringify({electionId:ballot.election.id,selections})});setReceipt(data.receipt);setStep('success')}catch(e){alert(e.message)}};
  if(!ballot) return <><PageHeader title="Election & Voting" subtitle="Secure member ballot"/><section className="panel empty-state"><Vote/><h3>No open election</h3><p>Voting will appear here when an election is open.</p></section></>;
  if(step==='success') return <><PageHeader title="Election & Voting" subtitle="Submission confirmed"/><section className="panel success-state"><CheckCircle2/><h2>Your ballot was submitted successfully</h2><p>Confirmation receipt</p><b>{receipt}</b></section></>;
  const positions=Array.isArray(ballot?.positions)?ballot.positions:[];
  const completed=Object.keys(selections).length;
  const progress=positions.length?Math.min(100,completed/positions.length*100):0;
  return <><PageHeader title="Election & Voting" subtitle={safeText(ballot?.election?.name)}/><div className="ballot-progress"><span>Voting progress</span><b>{completed} of {positions.length} positions completed</b></div><div className="progress-track"><div style={{width:`${progress}%`}}/></div>{step==='ballot'?<>
    {positions.map((p,i)=><section className="panel ballot-position" key={p?.id||i}><div className="position-title"><span>{i+1}</span><h3>{safeText(p?.name)}</h3></div><div className="candidate-grid">{(Array.isArray(p?.candidates)?p.candidates:[]).map((c,ci)=><label className={`candidate-card ${selections[p.id]===c?.id?'selected':''}`} key={c?.id||ci}><input type="radio" name={`position-${p.id}`} checked={selections[p.id]===c?.id} onChange={()=>setSelections({...selections,[p.id]:c.id})}/><div className="candidate-avatar">{safeText(c?.name).split(' ').filter(Boolean).map(x=>x[0]).join('').slice(0,2)||'C'}</div><div><b>{safeText(c?.name)}</b><span>{safeText(c?.biography)||'Candidate for '+safeText(p?.name)}</span></div></label>)}</div></section>)}
    <button className="primary review" onClick={()=>setStep('review')}>Review My Selections</button>
  </>:<section className="panel review-panel"><h2>Review your selections</h2>{positions.map(p=><div className="review-row" key={p?.id||safeText(p?.name)}><b>{safeText(p?.name)}</b><span>{safeText((Array.isArray(p?.candidates)?p.candidates:[]).find(c=>c?.id===selections[p.id])?.name)||'Not selected'}</span></div>)}<div className="form-actions"><button className="secondary" onClick={()=>setStep('ballot')}>Go Back</button><button className="primary" onClick={submit}>Submit Final Ballot</button></div></section>}</>;
}

function Results({ final=false }) {
  const [data,setData]=useState(null),[refresh,setRefresh]=useState(0);
  useEffect(()=>{api('/api/elections').then(es=>{
    if(!Array.isArray(es)) return;
    const e=es.find(x=>x?.status==='Open'||x?.status==='Closed')||es[0];
    if(e?.id) api(`${final?'/api/results/final':'/api/results/live'}/${e.id}`).then(value=>setData(value&&typeof value==='object'?value:null)).catch(()=>setData(null));
  }).catch(()=>setData(null))},[final,refresh]);
  useEffect(()=>{if(final)return;const socket=io(API||window.location.origin);socket.on('results-update',()=>setRefresh(x=>x+1));return()=>socket.disconnect()},[final]);
  if(!data) return <><PageHeader title={final?'Final Results':'Live Results'} subtitle={final?'Certified election results':'Current election tally'} /><section className="panel empty-state"><Trophy/><h3>{final?'Final results are awaiting publication':'Results unavailable'}</h3></section></>;
  const positions=Array.isArray(data.positions)?data.positions:[];
  return <><PageHeader title={final?'Final Results':'Live Results'} subtitle={safeText(data?.election?.name)} action={final&&<div className="report-actions"><button className="secondary" onClick={()=>window.print()}><Printer/> Print</button><button className="primary"><Download/> Download Final Results PDF</button></div>}/><div className="summary-strip"><div><span>Total eligible voters</span><b>{safeText(data.eligibleVoters)}</b></div><div><span>Ballots submitted</span><b>{safeText(data.ballotsSubmitted)}</b></div><div><span>Voter turnout</span><b>{safeText(data.turnout)}%</b></div></div>
    {positions.map((p,pi)=>{const candidates=Array.isArray(p?.candidates)?p.candidates:[];const sorted=[...candidates].sort((a,b)=>(Number(b?.votes)||0)-(Number(a?.votes)||0));return <section className="panel result-position" key={p?.id||pi}><div className="result-position-head"><h3>{safeText(p?.name)}</h3><span>{safeText(p?.totalVotes)} valid votes</span></div>{sorted.map((c,i)=><div className="result-row" key={c?.id||i}><div className="rank">{i+1}</div><div className="candidate-avatar small">{safeText(c?.name).split(' ').filter(Boolean).map(x=>x[0]).join('').slice(0,2)||'C'}</div><div className="result-info"><div><b>{safeText(c?.name)}</b>{i===0&&!p?.tied&&<span className="winner">WINNER</span>}{p?.tied&&i===0&&<span className="winner tied">TIED</span>}<strong>{safeText(c?.votes)} votes · {safeText(c?.percentage)}%</strong></div><div className="result-track"><div className={i===0?'winner-bar':i===1?'blue-bar':'orange-bar'} style={{width:`${Number(c?.percentage)||0}%`}}/></div></div></div>)}<div className="margin">{p?.tied?'Tied — committee tie-resolution required':`Winning margin: ${safeText(p?.margin)} vote${Number(p?.margin)===1?'':'s'}`}</div></section>})}</>;
}

function GenericPage({ name }) {
  const [rows,setRows]=useState([]);
  useEffect(()=>{
    if(name==='Settings') {setRows([]);return;}
    api(name==='Audit Logs'?'/api/audit':`/api/reports/${statusClass(name).replaceAll('-','-')}`).then(d=>setRows(Array.isArray(d)?d:(d&&Array.isArray(d.audit)?d.audit:[]))).catch(()=>setRows([]));
  },[name]);
  const titles={Reports:['Election Reports','Generate official PDF, Excel and printed reports'], 'Audit Logs':['Audit Logs','Tamper-evident administrative activity'],Settings:['Settings','Election system configuration']};
  return <><PageHeader title={titles[name]?.[0]||name} subtitle={titles[name]?.[1]} action={name==='Reports'?<button className="primary"><Download/> Generate Report</button>:null}/><section className="panel">
    {name==='Reports'?<div className="report-grid">{['Member registration','Approved candidates','Election participation','Live election','Final election results','Candidate performance','Position-by-position results','Voter turnout','Election audit'].map(r=><button key={r}><FileText/><span><b>{r}</b><small>PDF · Excel · Print</small></span><ChevronRight/></button>)}</div>:name==='Settings'?<div className="settings-grid"><label>Association name<input value="LOFA STUDENTS ASSOCIATION" readOnly/></label><label>Live results visibility<select><option>Committee and public</option><option>Committee only</option></select></label><label>Default position selection<select><option>One candidate per position</option><option>Multiple candidates per position</option></select></label><button className="primary">Save Settings</button></div>:<DataTable columns={['time','actor','action','type']} rows={rows}/>}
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

export default function App() {
  const getStoredUser = () => {
    try {
      const stored = localStorage.getItem('lofa-user') || sessionStorage.getItem('lofa-user');
      const token = localStorage.getItem('lofa-token') || sessionStorage.getItem('lofa-token');
      if (!stored || !token) return null;
      return JSON.parse(stored);
    } catch {
      return null;
    }
  };
  const [user,setUser]=useState(getStoredUser);
  const [page,setPage]=useState(() => localStorage.getItem('lofa-page') || 'Dashboard');
  const [mobile,setMobile]=useState(false);
  const [notifications,setNotifications]=useState([]);
  const [notificationsOpen,setNotificationsOpen]=useState(false);
  useEffect(() => {
    localStorage.setItem('lofa-page', page);
  }, [page]);
  useEffect(() => {
    if(!user) return;
    const loadNotifications=()=>api('/api/notifications').then(data=>setNotifications(Array.isArray(data)?data:[])).catch(()=>setNotifications([]));
    loadNotifications();
    const socket=io(API||window.location.origin);
    socket.on('notification', loadNotifications);
    const timer=setInterval(loadNotifications,30000);
    return()=>{socket.disconnect();clearInterval(timer)};
  }, [user]);
  const logout=()=>{
    localStorage.removeItem('lofa-token');
    localStorage.removeItem('lofa-user');
    sessionStorage.removeItem('lofa-token');
    sessionStorage.removeItem('lofa-user');
    setUser(null);
  };
  if(!user) return <Login onLogin={setUser}/>;
  const render=()=>{switch(page){case'Dashboard':return<Dashboard setPage={setPage}/>;case'Member Registration':return<Members/>;case'Candidate Registration':return<Candidates/>;case'Position Management':return<Positions/>;case'Election Management':return<Elections/>;case'Election & Voting':return<Ballot/>;case'Live Results':return<Results/>;case'Final Results':return<Results final/>;default:return<GenericPage name={page}/>}};
  const initials=safeText(user?.name).split(' ').filter(Boolean).map(x=>x[0]).join('').slice(0,2).toUpperCase()||'EA';
  const unreadCount=notifications.filter(item=>!item?.read).length;
  const markNotificationRead=(id)=>api(`/api/notifications/${id}/read`,{method:'PUT'}).then(()=>setNotifications(items=>items.map(item=>item.id===id?{...item,read:true}:item))).catch(()=>{});
  return <div className="app-shell">
    {mobile&&<button className="mobile-overlay" onClick={()=>setMobile(false)} />}
    <aside className={mobile?'sidebar open':'sidebar'}><div className="sidebar-brand"><div className="crest">LSA</div><div><strong>LOFA STUDENTS</strong><span>ASSOCIATION</span></div><button className="mobile-close" onClick={()=>setMobile(false)}><X/></button></div>
      <nav>{menu.map(([label,Icon])=>{const active=page===label;return <button key={label} className={active?'active':''} onClick={()=>{setPage(label);setMobile(false)}}><Icon/><span>{label}</span></button>})}</nav>
      <button className="logout" onClick={logout}><LogOut/><span>Logout</span></button>
    </aside>
    <div className="workspace"><header className="topbar"><button className="menu-button" onClick={()=>setMobile(true)}><Menu/></button><Logo/><div className="top-actions"><div className="notification-wrap"><button className="notification-button" onClick={()=>setNotificationsOpen(open=>!open)} aria-label="Notifications"><Bell />{unreadCount>0&&<span className="notification-count">{unreadCount}</span>}</button>{notificationsOpen&&<div className="notification-panel"><div className="notification-head"><b>Notifications</b><button onClick={()=>setNotificationsOpen(false)}>Close</button></div>{notifications.length?notifications.map(item=><button className={`notification-item ${item.read?'read':''}`} key={item.id} onClick={()=>markNotificationRead(item.id)}><b>{safeText(item.title)}</b><span>{safeText(item.message)}</span><small>{safeText(item.time)}</small></button>):<div className="notification-empty">No notifications</div>}</div>}</div><div className="admin-avatar">{initials}</div></div></header><main className="content"><PageErrorBoundary key={page}>{render()}</PageErrorBoundary></main></div>
  </div>;
}
