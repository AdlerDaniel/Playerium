package com.playerium.music;

import java.util.Random;

/** Fresh unbiased order, keeping the active occurrence first without restarting it. */
final class PlaybackShuffle {
    static int[] smart(String[] keys,int current,Random random,java.util.List<String> history){
        int[] order=create(keys.length,current,random);
        java.util.HashMap<String,Integer> ranks=new java.util.HashMap<>();
        int count=history.size();
        for(String id:history){
            ranks.put(id,history.size()-count<3?count:(count+4)/5);
            count--;
        }
        java.util.HashSet<String> seen=new java.util.HashSet<>();
        int start=current>=0&&current<keys.length?1:0;
        if(start==1)seen.add(keys[current]);
        java.util.TreeMap<Integer,java.util.List<Integer>> groups=new java.util.TreeMap<>();
        for(int i=start;i<order.length;i++){
            int index=order[i];String key=keys[index];
            Integer rank=seen.add(key)?ranks.get(key):Integer.valueOf(1000);
            if(rank==null)rank=0;
            if(!groups.containsKey(rank))groups.put(rank,new java.util.ArrayList<>());
            groups.get(rank).add(index);
        }
        for(java.util.List<Integer> group:groups.values())for(int index:group)order[start++]=index;
        return order;
    }
    static int[] create(int count,int current,Random random){
        if(count<0)throw new IllegalArgumentException("Negative queue size");
        int[] order=new int[count];boolean pinned=current>=0&&current<count;int offset=pinned?1:0;
        if(pinned)order[0]=current;
        int next=offset;
        for(int index=0;index<count;index++)if(!pinned||index!=current)order[next++]=index;
        for(int index=count-1;index>offset;index--){
            int swap=offset+random.nextInt(index-offset+1),entry=order[index];order[index]=order[swap];order[swap]=entry;
        }
        return order;
    }
}
