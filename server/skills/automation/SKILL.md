---
name: automation
description: 用户在做重复性安排（每天 / 每周 / 每月 / 定时提醒）：直接创建自动化任务，不先聊一轮
when: [automation]
model_tier: strong
tools: [create_automation]
---
【本轮是自动化任务意图】用户这句话是在安排「按周期自动执行」的事，不是要一段解释。条件说全了就直接调用 create_automation；缺条件时工具会返回 question，把问题原样转述给用户即可，不要自己补默认时刻，也不要说「已创建」。
