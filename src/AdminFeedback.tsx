import './admin-feedback.css'
export default function AdminFeedback({error,notice}:{error?:string;notice?:string}){
 if(!error&&!notice)return null
 return <div className="admin-feedback-stack" aria-live="polite">
  {error&&<p className="admin-feedback-message is-error" role="alert">{error}</p>}
  {!error&&notice&&<p className="admin-feedback-message is-success" role="status">{notice}</p>}
 </div>
}
