import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import ts from 'typescript'
import {exportResources} from '../src/lib/exportArtifactWorkflow.js'

test('every shared export control explicitly declares its source permission',()=>{
  let controls=0
  const visitDirectory=directory=>{
    for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
      const file=path.join(directory,entry.name)
      if(entry.isDirectory()){visitDirectory(file);continue}
      if(!file.endsWith('.tsx'))continue
      const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
      const visit=node=>{
        if((ts.isJsxSelfClosingElement(node)||ts.isJsxOpeningElement(node))&&['OperationalExportActions','AccountingReportExportActions'].includes(node.tagName.getText(source))){
          controls++
          const permission=node.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.getText(source)==='sourceResource')
          assert.ok(permission&&permission.initializer&&ts.isStringLiteral(permission.initializer),file+': export permission must be explicit, not inferred from the title')
          assert.ok(exportResources.includes(permission.initializer.text),file+': unknown source permission')
        }
        ts.forEachChild(node,visit)
      }
      visit(source)
    }
  }
  visitDirectory(fileURLToPath(new URL('../src/',import.meta.url)))
  assert.ok(controls>=60,'the routed business export controls must all be checked')
})
