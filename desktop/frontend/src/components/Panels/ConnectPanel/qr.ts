// QR versions 6-L and 9-L both use two equal blocks and an 8-bit byte count.
function multiply(a:number,b:number){
  let value=0;
  for(;b;b>>=1){
    if(b&1)value^=a;
    a=(a<<1)^((a&128)?0x11d:0);
  }
  return value;
}
function parity(block:number[],size:number){
  let divisor=[1],root=1;
  for(let i=0;i<size;i++){
    divisor=[...divisor,0].map((v,j)=>v^multiply(divisor[j-1]??0,root));
    root=multiply(root,2);
  }
  const work=[...block,...Array<number>(size).fill(0)];
  for(let i=0;i<block.length;i++){
    const factor=work[i];
    divisor.forEach((v,j)=>{work[i+j]^=multiply(v,factor);});
  }
  return work.slice(block.length);
}
export function qrSize(link:string){
  return new TextEncoder().encode(link).length>134?61:49;
}
export function qrPath(link:string){
  const bytes=new TextEncoder().encode(link);
  if(bytes.length>230)return null;
  const large=bytes.length>134, size=large?53:41, half=large?116:68, ecc=large?30:18;
  const data=[0x40|(bytes.length>>4)];
  let tail=bytes.length<<4;
  for(const byte of bytes){
    data.push((tail&255)|(byte>>4));
    tail=byte<<4;
  }
  data.push(tail&255);
  for(let i=0;data.length<half*2;i++)data.push(i%2?17:236);
  const a=data.slice(0,half),b=data.slice(half);
  const right=[...b,...parity(b,ecc)];
  const words=[...a,...parity(a,ecc)].flatMap((v,i)=>[v,right[i]]);
  const grid=Array.from({length:size},()=>new Int8Array(size).fill(-1));
  for(let i=0;i<size;i++)grid[6][i]=grid[i][6]=1-i%2;
  const centers=large?[[26,6],[6,26],[26,26],[46,26],[26,46],[46,46]]:[[34,34]];
  for(const [cx,cy] of [[3,3],[size-4,3],[3,size-4],...centers]){
    const alignment=cx!==3 && cy!==3,r=alignment?2:4;
    for(let y=cy-r;y<=cy+r;y++)for(let x=cx-r;x<=cx+r;x++){
      if(!grid[y]||x<0||x>=size)continue;
      const d=Math.max(Math.abs(cx-x),Math.abs(cy-y));
      grid[y][x]=Number(alignment?d!==1:d!==2&&d!==4);
    }
  }
  if(large)for(let i=0;i<18;i++){
    const x=size-11+i%3,y=Math.floor(i/3);
    grid[x][y]=grid[y][x]=(0x09a99>>i)&1;
  }
  // L, mask 0. The same format bits appear on both sides of the matrix.
  const bit=(i:number)=>(0x77c4>>i)&1;
  for(let i=0;i<15;i++){
    if(i<=7)grid[i<6?i:i+1][8]=bit(i);
    else grid[8][i===8?7:14-i]=bit(i);
    if(i<8)grid[8][size-1-i]=bit(i);
    else grid[size-15+i][8]=bit(i);
  }
  grid[size-8][8]=1;
  let index=0,up=true;
  for(let column=size-1;column>0;column-=2){
    if(column===6)column--;
    for(let row=0;row<size;row++){
      const y=up?size-1-row:row;
      for(let x=column;x>=column-1;x--)if(grid[y][x]===-1){
        grid[y][x]=((words[index>>3]>>(7-index%8))&1)^Number((x+y)%2===0);
        index++;
      }
    }
    up=!up;
  }
  return grid.map((row,y)=>Array.from(row,(on,x)=>on?`M${x+4} ${y+4}h1v1h-1z`:"").join("")).join("");
}
