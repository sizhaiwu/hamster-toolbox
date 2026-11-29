# Build-time only: brand the copied desktop runtime before hashing its inventory.
function Set-HamsterExecutableIcon([string]$Executable,[string]$Icon) {
    if ($env:OS -ne 'Windows_NT') { throw 'Executable icon updates require Windows.' }
    if (-not ('HamsterBuild.ExecutableIcon' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace HamsterBuild {
 public static class ExecutableIcon {
  delegate bool NameCallback(IntPtr module, IntPtr type, IntPtr name, IntPtr data);
  delegate bool LanguageCallback(IntPtr module, IntPtr type, IntPtr name, ushort language, IntPtr data);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr LoadLibraryExW(string file, IntPtr reserved, uint flags);
  [DllImport("kernel32.dll")] static extern bool FreeLibrary(IntPtr module);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool EnumResourceNamesW(IntPtr module, IntPtr type, NameCallback callback, IntPtr data);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool EnumResourceLanguagesW(IntPtr module, IntPtr type, IntPtr name, LanguageCallback callback, IntPtr data);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr BeginUpdateResourceW(string file, bool deleteExisting);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateResourceW(IntPtr update, IntPtr type, IntPtr name, ushort language, byte[] data, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool EndUpdateResourceW(IntPtr update, bool discard);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr FindResourceExW(IntPtr module, IntPtr type, IntPtr name, ushort language);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint SizeofResource(IntPtr module, IntPtr resource);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr LockResource(IntPtr resource);
  static Exception Error() { return new Win32Exception(Marshal.GetLastWin32Error()); }
  static int ID(IntPtr name) {
   long value=name.ToInt64();
   if(value<1 || value>65535) throw new InvalidDataException("Expected numeric executable icon resource ID.");
   return (int)value;
  }
  static List<Tuple<object,ushort>> Groups(IntPtr module) {
   var result=new List<Tuple<object,ushort>>();
   NameCallback names=(m,t,n,d)=>{
    object id=n.ToInt64()>65535 ? (object)Marshal.PtrToStringUni(n) : ID(n);
    LanguageCallback languages=(lm,lt,ln,lang,ld)=>{result.Add(Tuple.Create(id,lang));return true;};
    if(!EnumResourceLanguagesW(m,t,n,languages,IntPtr.Zero)) throw Error();
    return true;
   };
   if(!EnumResourceNamesW(module,(IntPtr)14,names,IntPtr.Zero)) throw Error();
   return result;
  }
  static List<byte[]> Images(byte[] ico) {
   if(ico.Length<6 || BitConverter.ToUInt16(ico,0)!=0 || BitConverter.ToUInt16(ico,2)!=1) throw new InvalidDataException("Invalid ICO header.");
   int count=BitConverter.ToUInt16(ico,4);
   if(count<1 || count>64 || ico.Length<6+16*count) throw new InvalidDataException("Invalid ICO directory.");
   var images=new List<byte[]>();
   for(int i=0;i<count;i++) {
    int offset=6+16*i;
    uint length=BitConverter.ToUInt32(ico,offset+8), start=BitConverter.ToUInt32(ico,offset+12);
    if(length==0 || start<6+16*count || (ulong)start+length>(ulong)ico.Length) throw new InvalidDataException("Invalid ICO image bounds.");
    var image=new byte[length];Buffer.BlockCopy(ico,(int)start,image,0,(int)length);images.Add(image);
   }
   return images;
  }
  static byte[] Read(IntPtr module,int type,object id,ushort language) {
   IntPtr name=id is string ? Marshal.StringToHGlobalUni((string)id) : (IntPtr)(int)id;
   IntPtr resource;
   try {resource=FindResourceExW(module,(IntPtr)type,name,language);}
   finally {if(id is string) Marshal.FreeHGlobal(name);}
   if(resource==IntPtr.Zero) throw Error();
   uint size=SizeofResource(module,resource);
   IntPtr data=LockResource(LoadResource(module,resource));
   if(data==IntPtr.Zero || size==0) throw Error();
   byte[] bytes=new byte[size];Marshal.Copy(data,bytes,0,(int)size);return bytes;
  }
  public static void Verify(string executable,string icon) {
   byte[] ico=File.ReadAllBytes(icon);var images=Images(ico);
   IntPtr module=LoadLibraryExW(executable,IntPtr.Zero,0x22);
   if(module==IntPtr.Zero) throw Error();
   try {
    var groups=Groups(module);
    if(groups.Count==0) throw new InvalidDataException("Executable has no icon group.");
    foreach(var group in groups) {
     byte[] directory=Read(module,14,group.Item1,group.Item2);
     if(directory.Length!=6+14*images.Count || BitConverter.ToUInt16(directory,4)!=images.Count) throw new InvalidDataException("Executable icon count mismatch.");
     for(int i=0;i<images.Count;i++) {
      int offset=6+14*i;
      if(!directory.Skip(offset).Take(12).SequenceEqual(ico.Skip(6+16*i).Take(12))) throw new InvalidDataException("Executable icon directory mismatch.");
      int id=BitConverter.ToUInt16(directory,offset+12);
      if(!Read(module,3,id,group.Item2).SequenceEqual(images[i])) throw new InvalidDataException("Executable icon pixels mismatch.");
     }
    }
   } finally {FreeLibrary(module);}
  }
  public static void Set(string executable,string icon) {
   byte[] ico=File.ReadAllBytes(icon);var images=Images(ico);
   var groups=new List<Tuple<object,ushort>>();int last=0;
   IntPtr module=LoadLibraryExW(executable,IntPtr.Zero,0x22);
   if(module==IntPtr.Zero) throw Error();
   try {
    groups=Groups(module);
    NameCallback names=(m,t,n,d)=>{if(n.ToInt64()<=65535) last=Math.Max(last,ID(n));return true;};
    if(!EnumResourceNamesW(module,(IntPtr)3,names,IntPtr.Zero)) throw Error();
   } finally {FreeLibrary(module);}
   if(groups.Count==0 || last+images.Count>65535) throw new InvalidDataException("Invalid executable icon resources.");
   byte[] directory=new byte[6+14*images.Count];Buffer.BlockCopy(ico,0,directory,0,6);
   for(int i=0;i<images.Count;i++) {
    Buffer.BlockCopy(ico,6+16*i,directory,6+14*i,12);
    Buffer.BlockCopy(BitConverter.GetBytes((ushort)(last+1+i)),0,directory,6+14*i+12,2);
   }
   IntPtr update=BeginUpdateResourceW(executable,false);
   if(update==IntPtr.Zero) throw Error();
   try {
    foreach(ushort language in groups.Select(x=>x.Item2).Distinct())
     for(int i=0;i<images.Count;i++)
      if(!UpdateResourceW(update,(IntPtr)3,(IntPtr)(last+1+i),language,images[i],(uint)images[i].Length)) throw Error();
    foreach(var group in groups) {
     IntPtr name=group.Item1 is string ? Marshal.StringToHGlobalUni((string)group.Item1) : (IntPtr)(int)group.Item1;
     try {if(!UpdateResourceW(update,(IntPtr)14,name,group.Item2,directory,(uint)directory.Length)) throw Error();}
     finally {if(group.Item1 is string) Marshal.FreeHGlobal(name);}
    }
    bool saved=EndUpdateResourceW(update,false);update=IntPtr.Zero;
    if(!saved) throw Error();
   } finally {if(update!=IntPtr.Zero) EndUpdateResourceW(update,true);}
   Verify(executable,icon);
  }
 }
}
'@
    }
    [HamsterBuild.ExecutableIcon]::Set([IO.Path]::GetFullPath($Executable),[IO.Path]::GetFullPath($Icon))
}
