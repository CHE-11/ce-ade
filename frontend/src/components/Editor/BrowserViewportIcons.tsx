export function Cutout({ id }: { id: string }) {
  return <svg id={id} width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <rect id={id+"-frame"} x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="1.7"/>
    <rect id={id+"-island"} x="7.5" y="5.5" width="9" height="3.5" rx="1.75"/>
  </svg>;
}
export function HomeBar({ id }: { id: string }) {
  return <svg id={id} width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <rect id={id+"-frame"} x="3" y="3" width="18" height="18" rx="5" fill="none" stroke="currentColor" strokeWidth="1.7"/>
    <rect id={id+"-bar"} x="6.5" y="16" width="11" height="2.5" rx="1.25"/>
  </svg>;
}
