"""Render the five-minute Lumina feature overview in docs/.

Uses Windows SAPI narration and imageio-ffmpeg. All screen panels are synthetic
illustrations so production records are not captured.
"""
import json, os, subprocess, tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import imageio_ffmpeg

ROOT = Path(__file__).resolve().parent
DATA = json.loads((ROOT / "lumina-video-script.json").read_text(encoding="utf-8"))
OUT = ROOT / "Lumina-Platform-Overview.mp4"
W, H, FPS = 1920, 1080, 30
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
FONTDIR = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
REG = str(FONTDIR / "segoeui.ttf")
BOLD = str(FONTDIR / "segoeuib.ttf")
NAVY, PANEL, TEAL, BLUE, MUTED, WHITE = "#0b1222", "#121d33", "#35d5c2", "#7aa8ff", "#a9b6ce", "#f5f8ff"

def font(size, bold=False):
    return ImageFont.truetype(BOLD if bold else REG, size)

def rounded(draw, box, fill, radius=18, outline=None, width=1):
    draw.rounded_rectangle(box, radius, fill=fill, outline=outline, width=width)

def textwrap_lines(draw, text, f, maxwidth):
    out=[]
    for para in text.split("\n"):
        line=""
        for word in para.split():
            trial=(line+" "+word).strip()
            if draw.textbbox((0,0),trial,font=f)[2] > maxwidth and line:
                out.append(line); line=word
            else: line=trial
        out.append(line)
    return out

def screen_mock(draw, idx, x=1110, y=175, w=690, h=650):
    rounded(draw,(x,y,x+w,y+h),"#f2f5fa",24)
    rounded(draw,(x,y,x+w,y+56),"#ffffff",24)
    draw.rectangle((x,y+34,x+w,y+56),fill="#ffffff")
    draw.ellipse((x+20,y+20,x+36,y+36),fill=TEAL)
    draw.text((x+50,y+12),"Lumina",font=font(23,True),fill="#1a2740")
    draw.text((x+w-154,y+17),"DEMO WORKSPACE",font=font(12,True),fill="#66748a")
    # Side rail and neutral placeholders, with no real user data.
    rounded(draw,(x+18,y+74,x+156,y+h-20),"#e5ebf4",14)
    labels=["Overview","Academics","Meetings","Reports","Support"]
    for j,label in enumerate(labels):
        yy=y+98+j*48
        if j==(idx%5): rounded(draw,(x+28,yy-5,x+145,yy+32),"#d0f5ef",9)
        draw.text((x+39,yy),label,font=font(14,j==(idx%5)),fill="#34425a")
    cx=x+176; cy=y+82; cw=w-198
    titles=["Welcome back","Academic record","Mentor workspace","Meeting room","Support pathway","Department overview","Institution insights","Admin controls","Quick tools","Next steps"]
    draw.text((cx,cy),titles[idx],font=font(23,True),fill="#15223a")
    # KPI cards
    for k,(lab,val) in enumerate([("Progress","On track"),("Updates","3 new"),("Next step","Review")]):
        xx=cx+k*(cw//3+4)
        rounded(draw,(xx,cy+47,xx+cw//3-10,cy+134),"#ffffff",12)
        draw.text((xx+14,cy+59),lab,font=font(12),fill="#6b7890")
        draw.text((xx+14,cy+82),val,font=font(17,True),fill="#263754")
    # chart / report area
    rounded(draw,(cx,cy+151,cx+cw,cy+332),"#ffffff",13)
    draw.text((cx+16,cy+164),"Progress and activity",font=font(15,True),fill="#34425a")
    base=cy+309
    for k,val in enumerate([56,94,70,126,105,150,132,170]):
        xx=cx+28+k*54
        draw.rounded_rectangle((xx,base-val,xx+27,base),8,fill=TEAL if k==7 else "#a9d9e3")
    # lower table, completely generic rows
    rounded(draw,(cx,cy+350,cx+cw,cy+487),"#ffffff",13)
    draw.text((cx+16,cy+365),"WORKFLOW OVERVIEW",font=font(12,True),fill="#718098")
    for r,label in enumerate(["Status update","Review item","Follow-up action"]):
        yy=cy+395+r*28
        draw.line((cx+16,yy-6,cx+cw-14,yy-6),fill="#e8edf4",width=1)
        draw.text((cx+18,yy),label,font=font(13),fill="#3a4961")
        draw.text((cx+cw-102,yy),["Ready","In review","Planned"][r],font=font(12,True),fill="#329b89")

def draw_scene(item, idx, total):
    im=Image.new("RGB",(W,H),NAVY); d=ImageDraw.Draw(im)
    # subtle orbital lines
    for i in range(8):
        xx=80+i*235
        d.line((xx,0,xx-240,H),fill="#111e35",width=2)
    d.ellipse((1540,-260,2080,280),outline="#173d55",width=3)
    d.ellipse((1590,-210,2030,230),outline="#164b59",width=2)
    d.text((88,64),"LUMINA  /  PLATFORM TOUR",font=font(17,True),fill=TEAL)
    d.text((1680,68),f"{idx+1:02d}  /  {total:02d}",font=font(16,True),fill=MUTED)
    d.text((88,150),item["kicker"],font=font(18,True),fill=BLUE)
    d.text((88,204),item["title"],font=font(49,True),fill=WHITE)
    yy=318
    for line in item["body"].split("\n"):
        rounded(d,(88,yy,1015,yy+62),PANEL,14,outline="#24334d",width=1)
        d.ellipse((110,yy+23,124,yy+37),fill=TEAL)
        d.text((147,yy+13),line,font=font(23),fill="#dce6f6")
        yy+=76
    screen_mock(d,idx)
    # footer disclaimer and progress
    d.text((88,1000),"Illustrative demo screens • no production records shown",font=font(15),fill="#8292ad")
    rounded(d,(88,1035,1830,1044),"#1c2b43",5)
    rounded(d,(88,1035,88+int(1742*(idx+1)/total),1044),TEAL,5)
    return im

def main():
    tmp=Path(tempfile.mkdtemp(prefix="lumina_video_"))
    clips=[]; subs=[]; cursor=0.0
    for i,item in enumerate(DATA):
        img=tmp/f"scene_{i:02}.png"; draw_scene(item,i,len(DATA)).save(img)
        slot=30.0
        # Five-minute visual cut with matching optional narration captions.
        clip=tmp/f"clip_{i:02}.mp4"
        vf="scale=1920:1080,zoompan=z='min(zoom+0.00015,1.025)':d=900:s=1920x1080:fps=30,format=yuv420p"
        subprocess.run([FFMPEG,"-y","-loop","1","-i",str(img),"-f","lavfi","-i","anullsrc=channel_layout=stereo:sample_rate=44100","-t",str(slot),"-vf",vf,"-r","30","-c:v","libx264","-preset","ultrafast","-crf","25","-c:a","aac","-b:a","96k","-shortest",str(clip)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        clips.append(clip)
        start=cursor; end=cursor+slot
        def stamp(s):
            ms=int(round(s*1000)); hh=ms//3600000; ms%=3600000; mm=ms//60000; ms%=60000; ss=ms//1000; ms%=1000
            return f"{hh:02}:{mm:02}:{ss:02},{ms:03}"
        subs.append(f"{i+1}\n{stamp(start)} --> {stamp(end)}\n{item['narration']}\n")
        cursor+=slot
        print(f"Scene {i+1}/10 ready")
    listing=tmp/"list.txt"
    listing.write_text("\n".join("file '"+str(p).replace("'","'\\''")+"'" for p in clips),encoding="utf-8")
    subprocess.run([FFMPEG,"-y","-f","concat","-safe","0","-i",str(listing),"-c","copy",str(OUT)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    (ROOT/"Lumina-Platform-Overview.srt").write_text("\n".join(subs),encoding="utf-8-sig")
    print(OUT)

if __name__=="__main__": main()
