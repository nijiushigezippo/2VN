import React,{useState} from 'react';
import {ArtDialog} from './ArtCard';

type Question={title:string;message:string;action:string;proceed:()=>void};

// A native window.confirm can leave Chromium without keyboard focus on Windows.
// Keep the decision in the same document and scoped to the initiating editor.
export function useSeriesConfirm(){
  const [question,setQuestion]=useState<Question>();
  function ask(title:string,message:string,action:string,proceed:()=>void){
    setQuestion({title,message,action,proceed});
  }
  const dismiss=()=>setQuestion(undefined);
  const confirmation=question && <ArtDialog key={question.title} title={question.title} close={dismiss}>
    <div className="series-manager series-confirm">
      <p>{question.message}</p>
      <div className="series-row">
        <button className="btn btn-ghost" onClick={dismiss}>取消</button>
        <button className="btn btn-accent" onClick={()=>{
          dismiss();
          question.proceed();
        }}>{question.action}</button>
      </div>
    </div>
  </ArtDialog>;
  return {ask,confirmation};
}
